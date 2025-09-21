// server.js
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'views/index.html')));

// In-memory single-session store (simple for demo)
// If you want multiple rooms later, convert sessions to map keyed by code.
const session = {
    id: 'main',
    players: {},       // socketId -> { id, name, score, attempts, joinedAt }
    order: [],         // socketIds in join order
    masterId: null,    // socketId of current master
    status: 'lobby',   // 'lobby' | 'in_progress'
    question: null,
    answer: null,      // normalized lowercase answer
    timer: null,
    durationSec: 60,
    winnerId: null
};

// Helpers
function sanitizeName(n) {
    if (typeof n !== 'string') return '';
    return n.trim().slice(0, 32);
}
function broadcastPlayers() {
    const players = session.order
        .filter(id => session.players[id])
        .map(id => {
            const p = session.players[id];
            return { id: p.id, name: p.name, score: p.score, attempts: p.attempts, isMaster: session.masterId === p.id };
        });
    io.emit('players_update', { players, count: players.length });
}
function broadcastChat(message) {
    // message: { type: 'system'|'chat'|'guess', text, name?, ts? }
    io.emit('chat_message', { ...message, ts: Date.now() });
}
function startRound(durationSec) {
    if (session.status === 'in_progress') return;
    session.status = 'in_progress';
    session.durationSec = Number(durationSec) || 60;
    session.winnerId = null;
    // reset attempts
    for (const id of Object.keys(session.players)) {
        session.players[id].attempts = 3;
    }
    io.emit('round_started', { question: session.question, durationSec: session.durationSec });
    broadcastPlayers();
    broadcastChat({ type: 'system', text: `Round started — ${session.durationSec}s. Good luck!` });

    session.timer = setTimeout(() => {
        // time up
        endRound('time');
    }, session.durationSec * 1000);
    // also emit a second-based ticker to clients
    let left = session.durationSec;
    session._ticker = setInterval(() => {
        left--;
        io.emit('timer_tick', { left });
        if (left <= 0) clearInterval(session._ticker);
    }, 1000);
}
function endRound(reason, winnerId = null) {
    if (session.timer) { clearTimeout(session.timer); session.timer = null; }
    if (session._ticker) { clearInterval(session._ticker); session._ticker = null; }

    session.status = 'lobby';
    session.winnerId = winnerId || null;

    if (reason === 'win' && winnerId && session.players[winnerId]) {
        session.players[winnerId].score += 10;
        broadcastChat({ type: 'system', text: `${session.players[winnerId].name} guessed correctly and won! (+10 points)` });
        io.emit('round_ended', { reason: 'win', winner: { id: winnerId, name: session.players[winnerId].name }, answer: session.answer });
    } else {
        broadcastChat({ type: 'system', text: `Time's up! The correct answer was: ${session.answer}` });
        io.emit('round_ended', { reason: 'time', winner: null, answer: session.answer });
    }

    // Reveal scores and update players
    broadcastPlayers();
    // clear Q/A for next round
    session.question = null;
    session.answer = null;

    // Rotate master to next player in order (after current master)
    rotateMaster();

    // notify new master
    if (session.masterId) {
        io.to(session.masterId).emit('you_are_master');
        broadcastChat({ type: 'system', text: `${session.players[session.masterId].name} is the new Game Master.` });
    }
}
function rotateMaster() {
    const ids = session.order.filter(id => session.players[id]);
    if (ids.length === 0) {
        session.masterId = null;
        return;
    }
    if (!session.masterId) {
        session.masterId = ids[0];
        return;
    }
    const idx = ids.indexOf(session.masterId);
    const nextIdx = (idx + 1) % ids.length;
    session.masterId = ids[nextIdx];
}
function resetSessionIfEmpty() {
    if (Object.keys(session.players).length === 0) {
        // clear any timers
        if (session.timer) { clearTimeout(session.timer); session.timer = null; }
        if (session._ticker) { clearInterval(session._ticker); session._ticker = null; }
        // reset
        session.players = {};
        session.order = [];
        session.masterId = null;
        session.status = 'lobby';
        session.question = null;
        session.answer = null;
        session.winnerId = null;
    }
}

// Socket handlers
io.on('connection', (socket) => {
    // client asks to join
    socket.on('join_session', (payload, ack) => {
        try {
            const name = sanitizeName(payload?.name);
            if (!name) return ack?.({ ok: false, error: 'Name required' });

            if (session.status === 'in_progress') {
                return ack?.({ ok: false, error: 'Game in progress — you cannot join now.' });
            }

            // prevent duplicate name in the session
            const exists = Object.values(session.players).some(p => p.name.toLowerCase() === name.toLowerCase());
            if (exists) return ack?.({ ok: false, error: 'Name already taken in this session' });

            const player = { id: socket.id, name, score: 0, attempts: 3, joinedAt: Date.now() };
            session.players[socket.id] = player;
            session.order.push(socket.id);
            if (!session.masterId) session.masterId = socket.id;

            socket.join(session.id);
            broadcastPlayers();
            broadcastChat({ type: 'system', text: `${name} joined the session.` });

            // send back session state
            ack?.({ ok: true, session: { status: session.status, masterId: session.masterId, playersCount: session.order.length } });

            // send personal info
            socket.emit('joined', { id: socket.id, isMaster: socket.id === session.masterId });

        } catch (err) {
            ack?.({ ok: false, error: 'Join failed' });
        }
    });

    socket.on('set_question', (payload, ack) => {
        const player = session.players[socket.id];
        if (!player) return ack?.({ ok: false, error: 'You are not in the session' });
        if (socket.id !== session.masterId) return ack?.({ ok: false, error: 'Only Game Master can set the question' });
        if (session.status === 'in_progress') return ack?.({ ok: false, error: 'Cannot set question during a running round' });

        const question = (payload?.question || '').trim().slice(0, 400);
        const answer = (payload?.answer || '').trim().slice(0, 200);
        if (!question || !answer) return ack?.({ ok: false, error: 'Both question and answer required' });

        session.question = question;
        session.answer = answer.toLowerCase();
        broadcastChat({ type: 'system', text: `Game Master set a new question.` });
        broadcastPlayers();
        ack?.({ ok: true });
    });

    socket.on('start_round', (payload, ack) => {
        const player = session.players[socket.id];
        if (!player) return ack?.({ ok: false, error: 'You are not in the session' });
        if (socket.id !== session.masterId) return ack?.({ ok: false, error: 'Only Game Master can start the round' });
        if (session.status === 'in_progress') return ack?.({ ok: false, error: 'Round already in progress' });

        // Rule: must be more than two players (>= 3)
        const playerCount = session.order.filter(id => session.players[id]).length;
        if (playerCount < 3) return ack?.({ ok: false, error: 'Need at least 3 players to start the round' });

        if (!session.question || !session.answer) return ack?.({ ok: false, error: 'Set question & answer first' });

        const durationSec = Number(payload?.durationSec) || session.durationSec || 60;
        startRound(durationSec);
        ack?.({ ok: true });
    });

    socket.on('submit_guess', (payload, ack) => {
        if (session.status !== 'in_progress') return ack?.({ ok: false, error: 'No active round' });
        const player = session.players[socket.id];
        if (!player) return ack?.({ ok: false, error: 'You are not in the session' });
        if (player.attempts <= 0) return ack?.({ ok: false, error: 'No attempts left' });

        const guess = (payload?.guess || '').trim().slice(0, 200);
        if (!guess) return ack?.({ ok: false, error: 'Empty guess' });

        // Broadcast the guess to the chat feed (non-spoiler)
        broadcastChat({ type: 'guess', text: guess, name: player.name });

        player.attempts -= 1;
        // Check correctness
        if (guess.toLowerCase() === session.answer) {
            session.winnerId = socket.id;
            endRound('win', socket.id);
            ack?.({ ok: true, correct: true, attemptsLeft: player.attempts });
            return;
        }

        // wrong guess
        // if attempts exhausted, inform player
        if (player.attempts <= 0) {
            socket.emit('attempts_exhausted');
        }
        broadcastPlayers();
        ack?.({ ok: true, correct: false, attemptsLeft: player.attempts });
    });

    socket.on('leave_session', (_payload, ack) => {
        const p = session.players[socket.id];
        if (p) {
            delete session.players[socket.id];
            session.order = session.order.filter(id => id !== socket.id);
            broadcastChat({ type: 'system', text: `${p.name} left the session.` });
            broadcastPlayers();
            if (socket.id === session.masterId) rotateMaster();
            resetSessionIfEmpty();
        }
        ack?.({ ok: true });
    });

    socket.on('disconnect', () => {
        const p = session.players[socket.id];
        if (p) {
            delete session.players[socket.id];
            session.order = session.order.filter(id => id !== socket.id);
            broadcastChat({ type: 'system', text: `${p.name} disconnected.` });
            if (socket.id === session.masterId) rotateMaster();
            broadcastPlayers();
            resetSessionIfEmpty();
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server listening on http://localhost:${PORT}`));

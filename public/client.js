// public/client.js
const socket = io();

// UI elements
const nameInput = document.getElementById('nameInput');
const joinBtn = document.getElementById('joinBtn');
const joinBox = document.getElementById('joinBox');

const masterBox = document.getElementById('masterBox');
const questionInput = document.getElementById('questionInput');
const answerInput = document.getElementById('answerInput');
const roundTimeInput = document.getElementById('roundTimeInput');
const setQuestionBtn = document.getElementById('setQuestionBtn');
const startRoundBtn = document.getElementById('startRoundBtn');
const nextRoundBtn = document.getElementById('nextRoundBtn');

const playersList = document.getElementById('playersList');
const playersCount = document.getElementById('playersCount');
const scoresList = document.getElementById('scoresList');

const chat = document.getElementById('chat');
const guessBox = document.getElementById('guessBox');
const guessInput = document.getElementById('guessInput');
const guessBtn = document.getElementById('guessBtn');
const attemptsLeftSpan = document.getElementById('attemptsLeft');

const timerDisplay = document.getElementById('timerDisplay');
const roundState = document.getElementById('roundState');
const currentQuestion = document.getElementById('currentQuestion');
const winnerBox = document.getElementById('winnerBox');
const winnerNameSpan = document.getElementById('winnerName');
const answerReveal = document.getElementById('answerReveal');
const revealedAnswer = document.getElementById('revealedAnswer');

const toasts = document.getElementById('toasts');

let myId = null;
let isMaster = false;
let myAttempts = 3;
let localPlayers = []; // mirror of players

// helpers
function toast(text, ms = 3500) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = text;
    toasts.appendChild(el);
    setTimeout(() => { el.remove(); }, ms);
}
function addMessage(type, text, name) {
    const el = document.createElement('div');
    el.className = `msg ${type === 'system' ? 'system' : (name === 'You' ? 'own' : 'other')}`;
    if (type !== 'system' && name) {
        const meta = document.createElement('div'); meta.className = 'meta'; meta.textContent = name;
        el.appendChild(meta);
    }
    el.appendChild(document.createTextNode(text));
    chat.appendChild(el);
    chat.scrollTop = chat.scrollHeight;
}
function renderPlayers(players) {
    localPlayers = players;
    playersList.innerHTML = '';
    players.forEach(p => {
        const li = document.createElement('li');
        li.innerHTML = `<span>${p.name}${p.isMaster ? ' <strong>(GM)</strong>' : ''}</span><span>${p.score} pts</span>`;
        playersList.appendChild(li);
    });
    playersCount.textContent = players.length;
    // scores also
    scoresList.innerHTML = '';
    players.forEach(p => {
        const li = document.createElement('li');
        li.textContent = `${p.name}: ${p.score} pts`;
        scoresList.appendChild(li);
    });
    // update my attempts display
    const me = players.find(x => x.id === myId);
    if (me) {
        myAttempts = me.attempts;
        attemptsLeftSpan.textContent = myAttempts;
        if (myAttempts <= 0) {
            guessBox.classList.add('hidden');
        } else {
            if (sessionStatus() === 'in_progress') guessBox.classList.remove('hidden');
        }
    }
}
function sessionStatus() {
    return roundState.textContent.toLowerCase().includes('lobby') ? 'lobby' : 'in_progress';
}

// join
joinBtn.addEventListener('click', () => {
    const name = nameInput.value.trim();
    if (!name) return toast('Enter a name');
    socket.emit('join_session', { name }, (res) => {
        if (!res || !res.ok) {
            toast(res?.error || 'Failed to join');
            return;
        }
        myId = socket.id;
        joinBox.classList.add('hidden');
        toast('Joined session');
        // mark master UI if set by server later
    });
});

// server events
socket.on('joined', (data) => {
    if (data.isMaster) {
        isMaster = true;
        masterBox.classList.remove('hidden');
        toast('You are the Game Master');
    } else {
        isMaster = false;
        masterBox.classList.add('hidden');
    }
});

socket.on('players_update', (payload) => {
    renderPlayers(payload.players);
});

socket.on('chat_message', (msg) => {
    if (msg.type === 'system') addMessage('system', msg.text);
    else if (msg.type === 'guess') addMessage('other', msg.text, msg.name);
    else addMessage('other', msg.text, msg.name);
});

socket.on('you_are_master', () => {
    isMaster = true;
    masterBox.classList.remove('hidden');
    toast('You are now the Game Master');
});

socket.on('round_started', (payload) => {
    roundState.textContent = 'In Progress';
    currentQuestion.textContent = payload.question;
    timerDisplay.textContent = `${payload.durationSec}s`;
    addMessage('system', 'Round started — question shown');
    guessBox.classList.remove('hidden');
    answerReveal.classList.add('hidden');
    winnerBox.classList.add('hidden');
});

socket.on('timer_tick', ({ left }) => {
    timerDisplay.textContent = `${left}s`;
});

socket.on('round_ended', (payload) => {
    roundState.textContent = 'Lobby';
    currentQuestion.textContent = '—';
    revealedAnswer.textContent = payload.answer || '—';
    answerReveal.classList.remove('hidden');
    if (payload.reason === 'win' && payload.winner) {
        winnerBox.classList.remove('hidden');
        winnerNameSpan.textContent = payload.winner.name;
        addMessage('system', `${payload.winner.name} won!`);
        toast(`${payload.winner.name} won!`);
    } else {
        winnerBox.classList.add('hidden');
        addMessage('system', `No winner — time expired. Answer: ${payload.answer}`);
        toast(`Time's up — answer: ${payload.answer}`);
    }
    guessBox.classList.add('hidden');
    // show Next Round if I'm master
    if (isMaster) nextRoundBtn.classList.remove('hidden');
});

socket.on('timer_tick', ({ left }) => {
    timerDisplay.textContent = `${left}s`;
});

socket.on('attempts_exhausted', () => {
    toast('You have no attempts left this round');
    guessBox.classList.add('hidden');
});

socket.on('wrong_guess', (attempts) => {
    toast(`Wrong guess — attempts left: ${attempts}`);
});

socket.on('winner', (payload) => {
    // older event - keep for compatibility
    addMessage('system', `${payload.winner} won!`);
    toast(`${payload.winner} won!`);
});

socket.on('game_started', () => {
    // for compatibility; handled by round_started
});

socket.on('error_msg', (msg) => toast(msg || 'Error'));
socket.on('success_msg', (msg) => toast(msg || 'Done'));

// UI actions
setQuestionBtn.addEventListener('click', () => {
    if (!isMaster) return toast('Only Game Master can set question');
    const q = questionInput.value.trim();
    const a = answerInput.value.trim();
    if (!q || !a) return toast('Enter question and answer');
    socket.emit('set_question', { question: q, answer: a }, (res) => {
        if (!res?.ok) return toast(res?.error || 'Failed to set question');
        toast('Question saved');
    });
});

startRoundBtn.addEventListener('click', () => {
    if (!isMaster) return toast('Only Game Master can start the round');
    const secs = Number(roundTimeInput.value) || 60;
    socket.emit('start_round', { durationSec: secs }, (res) => {
        if (!res?.ok) return toast(res?.error || 'Cannot start round');
        nextRoundBtn.classList.add('hidden');
    });
});

nextRoundBtn.addEventListener('click', () => {
    // allow GM to start next round after previous ended
    startRoundBtn.click();
});

guessBtn.addEventListener('click', () => {
    const g = guessInput.value.trim();
    if (!g) return toast('Type a guess');
    socket.emit('submit_guess', { guess: g }, (res) => {
        if (!res?.ok) return toast(res?.error || 'Guess failed');
        // show own message
        addMessage('own', g, 'You');
        guessInput.value = '';
        attemptsLeftSpan.textContent = res.attemptsLeft ?? attemptsLeftSpan.textContent;
        if (res.correct) {
            toast('Correct! You won!');
        } else {
            if ((res.attemptsLeft ?? 0) <= 0) {
                guessBox.classList.add('hidden');
            }
        }
    });
});

// convenience: press Enter to guess
guessInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') guessBtn.click(); });
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinBtn.click(); });

// keep UI consistent on unload
window.addEventListener('beforeunload', () => {
    socket.emit('leave_session', {});
});

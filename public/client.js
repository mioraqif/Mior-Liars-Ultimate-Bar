const socket = io();

function qs(id){ return document.getElementById(id); }
function setHidden(el, hidden){ el.classList.toggle('hidden', hidden); }

function getRoomIdFromUrl() {
  const m = window.location.pathname.match(/\/r\/([A-Za-z0-9_-]+)/);
  if (m) return m[1];
  const p = new URLSearchParams(window.location.search);
  return p.get('room') || '';
}
let ROOM_ID = getRoomIdFromUrl();

// Elements
const createBtn = qs('createRoomBtn');
const joinBtn = qs('joinRoomBtn');
const roomInput = qs('roomInput');
const shareUrl = qs('shareUrl');
const lobby = qs('lobby');
const playersDiv = qs('players');
const hostLabel = qs('hostLabel');
const roomIdLabel = qs('roomIdLabel');
const nameInput = qs('nameInput');
const saveNameBtn = qs('saveNameBtn');
const startBtn = qs('startBtn');

const roundPanel = qs('roundPanel');
const tableTypeEl = qs('tableType');
const turnNameEl = qs('turnName');
const callLiarBtn = qs('callLiarBtn');
const logDiv = qs('log');

const handArea = qs('handArea');
const handDiv = qs('hand');
const playBtn = qs('playBtn');

let MY_HAND = [];
let SELECTED = new Set();
let STATE = null;

function updateShareUrl() {
  if (!ROOM_ID) { shareUrl.textContent = ''; return; }
  const url = `${location.origin}/r/${ROOM_ID}`;
  shareUrl.textContent = url;
  window.history.replaceState({}, '', `/r/${ROOM_ID}`);
}

async function createRoom() {
  const res = await fetch('/api/create-room', { method: 'POST' });
  const data = await res.json();
  ROOM_ID = data.roomId;
  updateShareUrl();
  joinRoom();
}
function joinRoom() {
  if (!ROOM_ID) ROOM_ID = roomInput.value.trim();
  if (!ROOM_ID) return alert('Enter a Room ID or create one.');
  socket.emit('join-room', { roomId: ROOM_ID, name: localStorage.getItem('mlb_name') || '' });
  setHidden(qs('createJoin'), true);
  setHidden(lobby, false);
  roomIdLabel.textContent = ROOM_ID;
  updateShareUrl();
}

function setName() {
  const name = nameInput.value.trim() || 'Player';
  localStorage.setItem('mlb_name', name);
  socket.emit('set-name', { roomId: ROOM_ID, name });
}

function renderPlayers(state) {
  playersDiv.innerHTML = '';
  state.players.forEach(p => {
    const span = document.createElement('span');
    span.className = 'badge' + (p.id === state.hostId ? ' host' : '');
    span.textContent = (p.id === socket.id ? 'You: ' : '') + p.name;
    playersDiv.appendChild(span);
    if (p.id === state.hostId) hostLabel.textContent = p.name;
  });
}

function cardLabel(c){
  if (c === 'JOKER') return '🃏 Joker';
  return c;
}

function renderHand(cards) {
  MY_HAND = cards.slice();
  SELECTED.clear();
  handDiv.innerHTML = '';
  cards.forEach((c, idx) => {
    const span = document.createElement('span');
    span.className = 'cardchip' + (c === 'JOKER' ? ' joker' : '');
    span.textContent = cardLabel(c);
    span.addEventListener('click', () => {
      if (SELECTED.has(idx)) { SELECTED.delete(idx); span.classList.remove('selected'); }
      else {
        if (SELECTED.size >= 3) return; // limit 1–3
        SELECTED.add(idx); span.classList.add('selected');
      }
      playBtn.disabled = SELECTED.size === 0 || !isMyTurn();
    });
    handDiv.appendChild(span);
  });
  setHidden(handArea, false);
}

function addLog(text){
  const div = document.createElement('div');
  div.className = 'entry';
  div.textContent = text;
  logDiv.prepend(div);
}

function isMyTurn(){
  const currentId = STATE?.order?.[STATE.turnIndex % (STATE.order?.length||1)];
  return currentId === socket.id && STATE?.phase === 'playing';
}

function syncUI(state){
  STATE = state;
  renderPlayers(state);
  const currentId = state.order?.[state.turnIndex % (state.order?.length||1)];
  const currentName = state.players.find(p => p.id === currentId)?.name || '—';
  tableTypeEl.textContent = state.tableType || '-';
  turnNameEl.textContent = currentName;
  setHidden(roundPanel, state.phase === 'lobby');
  playBtn.disabled = SELECTED.size === 0 || !isMyTurn();
  callLiarBtn.disabled = (state.phase !== 'awaiting_challenge');
}

createBtn.addEventListener('click', createRoom);
joinBtn.addEventListener('click', joinRoom);
saveNameBtn.addEventListener('click', setName);
startBtn.addEventListener('click', () => socket.emit('start-game', { roomId: ROOM_ID }));

playBtn.addEventListener('click', () => {
  if (SELECTED.size === 0) return;
  if (!isMyTurn()) return alert('Not your turn.');
  const indices = Array.from(SELECTED).sort((a,b)=>b-a);
  const toPlay = indices.map(i => MY_HAND[i]);
  socket.emit('play-cards', { roomId: ROOM_ID, cards: toPlay });
  // Clear selection
  SELECTED.clear();
  renderHand(MY_HAND.filter((_,i)=>!indices.includes(i)));
});

callLiarBtn.addEventListener('click', () => {
  socket.emit('call-liar', { roomId: ROOM_ID });
});

// Socket events
socket.on('error-message', (msg) => alert(msg));

socket.on('room-state', (state) => {
  syncUI(state);
});

socket.on('your-hand', (cards) => {
  renderHand(cards);
});

socket.on('play-announced', (data) => {
  addLog(`${data.name} played ${data.count} as ${data.claimedType}.`);
});

socket.on('reveal-play', (p) => {
  addLog(`Reveal: ${p.name} played [ ${p.cards.join(', ')} ] as ${p.claimedType} → ${p.truthful ? 'TRUTH' : 'LIAR'} — Loser: ${p.loserName}`);
});

// Init
const storedName = localStorage.getItem('mlb_name');
if (storedName) nameInput.value = storedName;
if (ROOM_ID) { joinRoom(); } else { updateShareUrl(); }
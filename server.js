import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: '*' } });

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------------- In-memory game state ----------------
/**
room = {
  players: Map(socketId -> {name})
  hostId: string|null
  hands: Map(socketId -> string[])
  order: string[]                 // player order
  turnIndex: number               // whose turn (index in order)
  tableIndex: number              // 0=A, 1=K, 2=Q
  lastPlay: { playerId, claimedType, cards } | null
  phase: 'lobby'|'playing'|'awaiting_challenge'
}
*/
const rooms = new Map();

const TABLE_TYPES = ['A','K','Q']; // rotate A -> K -> Q -> A...

function makeRoomId(){ return crypto.randomBytes(4).toString('base64url').slice(0,6); }

function createAKQDeck(){
  // 6×A, 6×K, 6×Q, 2×JOKER = 20 cards
  const d = [];
  for (let i=0;i<6;i++){ d.push('A'); }
  for (let i=0;i<6;i++){ d.push('K'); }
  for (let i=0;i<6;i++){ d.push('Q'); }
  d.push('JOKER','JOKER');
  return d;
}

function shuffle(a){
  for (let i=a.length-1;i>0;i--){
    const j = Math.floor(Math.random()*(i+1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

app.post('/api/create-room', (req,res) => {
  let id;
  do { id = makeRoomId(); } while (rooms.has(id));
  rooms.set(id, {
    players: new Map(),
    hostId: null,
    hands: new Map(),
    order: [],
    turnIndex: 0,
    tableIndex: 0, // start at A
    lastPlay: null,
    phase: 'lobby'
  });
  res.json({ roomId: id, joinUrl: `${req.protocol}://${req.get('host')}/r/${id}` });
});

app.get('/r/:roomId', (req,res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

io.on('connection', (socket) => {

  socket.on('join-room', ({ roomId, name }) => {
    const room = rooms.get(roomId);
    if (!room) return socket.emit('error-message','Room not found.');
    socket.join(roomId);
    room.players.set(socket.id, { name: name || 'Player' });
    if (!room.hostId) room.hostId = socket.id;
    if (!room.order.includes(socket.id)) room.order.push(socket.id);
    sync(roomId);
  });

  socket.on('set-name', ({ roomId, name }) => {
    const room = rooms.get(roomId);
    if (!room) return;
    const p = room.players.get(socket.id);
    if (p) p.name = (name || 'Player');
    sync(roomId);
  });

  socket.on('start-game', ({ roomId }) => {
    const room = rooms.get(roomId);
    if (!room) return;
    if (socket.id !== room.hostId) return socket.emit('error-message','Only host can start.');

    // build and deal deck
    const deck = shuffle(createAKQDeck());
    const players = room.order.filter(id => room.players.has(id));
    const maxPlayers = Math.floor(deck.length / 5); // 20 / 5 = 4
    if (players.length === 0) return;
    if (players.length > maxPlayers){
      return io.to(roomId).emit('error-message', `Too many players for this deck. Max ${maxPlayers}.`);
    }
    room.hands = new Map(players.map(id => [id, []]));
    for (let r=0; r<5; r++){
      for (const id of players){
        room.hands.get(id).push(deck.pop());
      }
    }
    // send private hands
    for (const [pid, hand] of room.hands.entries()){
      io.to(pid).emit('your-hand', hand);
    }
    room.turnIndex = 0;    // first player in order goes first
    room.tableIndex = 0;   // start at A
    room.lastPlay = null;
    room.phase = 'playing';
    sync(roomId);
  });

  socket.on('play-cards', ({ roomId, cards }) => {
    const room = rooms.get(roomId);
    if (!room) return;
    if (room.phase !== 'playing') return socket.emit('error-message','Not the time to play.');
    const currentId = room.order[room.turnIndex % room.order.length];
    if (socket.id !== currentId) return socket.emit('error-message','Wait your turn.');
    if (!Array.isArray(cards) || cards.length < 1 || cards.length > 3) return socket.emit('error-message','Play 1–3 cards.');

    const hand = room.hands.get(socket.id) || [];
    // validate player owns the cards
    const copy = hand.slice();
    for (const c of cards){
      const idx = copy.indexOf(c);
      if (idx === -1) return socket.emit('error-message','You do not have those cards.');
      copy.splice(idx,1);
    }
    // remove from hand
    for (const c of cards){
      const i = hand.indexOf(c);
      hand.splice(i,1);
    }
    room.hands.set(socket.id, hand);
    io.to(socket.id).emit('your-hand', hand);

    const claimedType = TABLE_TYPES[room.tableIndex];
    room.lastPlay = { playerId: socket.id, claimedType, cards };
    room.phase = 'awaiting_challenge';

    io.to(roomId).emit('play-announced', {
      playerId: socket.id,
      name: room.players.get(socket.id)?.name || 'Player',
      claimedType,
      count: cards.length
    });
    sync(roomId);
  });

  socket.on('call-liar', ({ roomId }) => {
    const room = rooms.get(roomId);
    if (!room) return;
    if (room.phase !== 'awaiting_challenge') return;
    const play = room.lastPlay;
    if (!play) return;

    // Truth if every card is tableType or JOKER (wild)
    const truthful = play.cards.every(c => c === TABLE_TYPES[room.tableIndex] || c === 'JOKER');
    const callerId = socket.id;
    const loserId = truthful ? callerId : play.playerId;

    io.to(roomId).emit('reveal-play', {
      playerId: play.playerId,
      name: room.players.get(play.playerId)?.name || 'Player',
      claimedType: play.claimedType,
      cards: play.cards,
      truthful,
      loserId,
      loserName: room.players.get(loserId)?.name || 'Player'
    });

    // Advance turn and table type (rotate A→K→Q→A…)
    room.turnIndex = (room.turnIndex + 1) % room.order.length;
    room.tableIndex = (room.tableIndex + 1) % TABLE_TYPES.length;
    room.lastPlay = null;
    room.phase = 'playing';
    sync(roomId);
  });

  socket.on('disconnecting', () => {
    for (const roomId of socket.rooms){
      if (!rooms.has(roomId)) continue;
      const room = rooms.get(roomId);
      room.players.delete(socket.id);
      room.hands.delete(socket.id);
      room.order = room.order.filter(id => id !== socket.id);
      if (room.hostId === socket.id){
        room.hostId = room.order[0] || null;
      }
      if (room.players.size === 0){
        rooms.delete(roomId);
      } else {
        sync(roomId);
      }
    }
  });

  function sync(roomId){
    const room = rooms.get(roomId);
    if (!room) return;
    const tableType = TABLE_TYPES[room.tableIndex];
    io.to(roomId).emit('room-state', {
      roomId,
      hostId: room.hostId,
      players: Array.from(room.players, ([id, obj]) => ({ id, name: obj.name })),
      order: room.order,
      turnIndex: room.turnIndex,
      phase: room.phase,
      tableType
    });
  }
});

const PORT = process.env.PORT || 3000;
httpServer.listen(PORT, () => {
  console.log(`Mior's Liar's Bar running on http://localhost:${PORT}`);
});
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const rooms = {};

function createDeck() {
  const colors = ['red', 'black', 'blue', 'yellow'];
  let deck = [];
  let id = 1;
  for (let set = 0; set < 2; set++) {
    for (const color of colors) {
      for (let num = 1; num <= 13; num++) {
        deck.push({ id: id++, color, num, isFakeJoker: false });
      }
    }
  }
  deck.push({ id: id++, color: 'joker', num: 0, isFakeJoker: true });
  deck.push({ id: id++, color: 'joker', num: 0, isFakeJoker: true });

  // Karıştır
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function generateRoomCode() {
  return Math.random().toString(36).substring(2, 6).toUpperCase();
}

function broadcastRoom(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  room.players.forEach((player, index) => {
    if (player.isBot) return;
    io.to(player.id).emit('roomState', {
      code: room.code,
      started: room.started,
      myIndex: index,
      turn: room.turn,
      phase: room.phase,
      indicator: room.indicator,
      okey: room.okey,
      deckCount: room.deck.length,
      discards: room.discards,
      openedSets: room.openedSets,
      winner: room.winner,
      players: room.players.map((p, idx) => ({
        name: p.name,
        isBot: p.isBot,
        tileCount: p.hand.length,
        hasOpened: p.hasOpened,
        index: idx
      })),
      myHand: player.hand
    });
  });
}

function handleBotTurn(roomCode) {
  const room = rooms[roomCode];
  if (!room || !room.started || room.winner) return;
  const currentPlayer = room.players[room.turn];
  if (!currentPlayer || !currentPlayer.isBot) return;

  setTimeout(() => {
    if (!rooms[roomCode] || room.winner) return;
    if (room.phase === 'draw') {
      if (room.deck.length === 0) {
        room.winner = 'Berabere (Taş Bitti)';
        broadcastRoom(roomCode);
        return;
      }
      currentPlayer.hand.push(room.deck.pop());
      room.phase = 'discard';
      broadcastRoom(roomCode);
    }

    setTimeout(() => {
      if (!rooms[roomCode] || room.winner) return;
      const discardIndex = Math.floor(Math.random() * currentPlayer.hand.length);
      const [discarded] = currentPlayer.hand.splice(discardIndex, 1);
      room.discards[room.turn].push(discarded);

      if (currentPlayer.hand.length === 0) {
        room.winner = currentPlayer.name;
      } else {
        room.turn = (room.turn + 1) % 4;
        room.phase = 'draw';
      }
      broadcastRoom(roomCode);
      handleBotTurn(roomCode);
    }, 900);
  }, 900);
}

io.on('connection', (socket) => {
  socket.on('createRoom', (playerName) => {
    const code = generateRoomCode();
    rooms[code] = {
      code,
      started: false,
      players: [{ id: socket.id, name: playerName || 'Oyuncu 1', isBot: false, hand: [], hasOpened: false }],
      deck: [],
      discards: [[], [], [], []],
      openedSets: [],
      indicator: null,
      okey: null,
      turn: 0,
      phase: 'discard',
      winner: null
    };
    socket.join(code);
    socket.roomCode = code;
    broadcastRoom(code);
  });

  socket.on('joinRoom', ({ code, playerName }) => {
    const roomCode = code.toUpperCase().trim();
    const room = rooms[roomCode];
    if (!room) return socket.emit('errorMsg', 'Oda bulunamadı!');
    if (room.started) return socket.emit('errorMsg', 'Bu oyun çoktan başladı!');
    if (room.players.length >= 4) return socket.emit('errorMsg', 'Oda dolu (4/4)!');

    room.players.push({ id: socket.id, name: playerName || `Oyuncu ${room.players.length + 1}`, isBot: false, hand: [], hasOpened: false });
    socket.join(roomCode);
    socket.roomCode = roomCode;
    broadcastRoom(roomCode);
  });

  socket.on('addBot', () => {
    const room = rooms[socket.roomCode];
    if (!room || room.started || room.players.length >= 4) return;
    room.players.push({
      id: 'bot_' + Math.random().toString(36).substring(2, 7),
      name: `Bot ${room.players.length + 1}`,
      isBot: true,
      hand: [],
      hasOpened: false
    });
    broadcastRoom(room.code);
  });

  socket.on('startGame', () => {
    const room = rooms[socket.roomCode];
    if (!room || room.started || room.players.length !== 4) return;

    const deck = createDeck();
    // Gösterge belirle (Sahte okey olmasın)
    let indIdx = deck.findIndex(t => !t.isFakeJoker);
    const indicator = deck.splice(indIdx, 1)[0];
    const okeyNum = indicator.num === 13 ? 1 : indicator.num + 1;

    room.indicator = indicator;
    room.okey = { color: indicator.color, num: okeyNum };
    room.deck = deck;
    room.discards = [[], [], [], []];
    room.openedSets = [];
    room.winner = null;
    room.turn = 0;
    room.phase = 'discard'; // İlk oyuncu 22 taşla başlar

    room.players.forEach((p, idx) => {
      p.hasOpened = false;
      const count = idx === 0 ? 22 : 21;
      p.hand = room.deck.splice(0, count);
    });

    room.started = true;
    broadcastRoom(room.code);
    handleBotTurn(room.code);
  });

  socket.on('drawFromDeck', () => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.winner) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'draw') return;

    if (room.deck.length === 0) {
      room.winner = 'Berabere (Ortada Taş Bitti)';
      return broadcastRoom(room.code);
    }

    room.players[pIdx].hand.push(room.deck.pop());
    room.phase = 'discard';
    broadcastRoom(room.code);
  });

  socket.on('drawFromDiscard', () => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.winner) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'draw') return;

    const prevIdx = (pIdx + 3) % 4;
    if (room.discards[prevIdx].length === 0) return;

    const tile = room.discards[prevIdx].pop();
    room.players[pIdx].hand.push(tile);
    room.phase = 'discard';
    broadcastRoom(room.code);
  });

  socket.on('discardTile', (tileId) => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.winner) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'discard') return;

    const hand = room.players[pIdx].hand;
    const tIdx = hand.findIndex(t => t.id === tileId);
    if (tIdx === -1) return;

    const [discarded] = hand.splice(tIdx, 1);
    room.discards[pIdx].push(discarded);

    if (hand.length === 0) {
      room.winner = room.players[pIdx].name;
    } else {
      room.turn = (room.turn + 1) % 4;
      room.phase = 'draw';
    }
    broadcastRoom(room.code);
    handleBotTurn(room.code);
  });

  socket.on('openHand', ({ sets, totalPoints }) => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.winner) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'discard') return;

    const player = room.players[pIdx];
    if (!player.hasOpened && totalPoints < 101) {
      return socket.emit('errorMsg', `El açmak için en az 101 puan lazım! (Şu an: ${totalPoints})`);
    }

    const usedIds = new Set(sets.flat().map(t => t.id));
    player.hand = player.hand.filter(t => !usedIds.has(t.id));
    player.hasOpened = true;
    sets.forEach(group => {
      room.openedSets.push({ owner: player.name, tiles: group });
    });

    broadcastRoom(room.code);
  });

  socket.on('disconnect', () => {
    const code = socket.roomCode;
    if (code && rooms[code]) {
      const room = rooms[code];
      const pIdx = room.players.findIndex(p => p.id === socket.id);
      if (pIdx !== -1) {
        if (!room.started) {
          room.players.splice(pIdx, 1);
          if (room.players.length === 0) delete rooms[code];
          else broadcastRoom(code);
        } else {
          room.players[pIdx].isBot = true;
          room.players[pIdx].name += ' (Bot)';
          broadcastRoom(code);
          handleBotTurn(code);
        }
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`101 Okey Sunucusu ${PORT} portunda çalışıyor!`));
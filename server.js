const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/ping', (req, res) => res.status(200).send('ok'));

const rooms = {};
const COLORS = ['red', 'black', 'blue', 'yellow'];
const FEMALE_BOT_NAMES = [
  'Selin', 'Zeynep', 'Elif', 'Ece', 'Ayşe', 'Merve', 'İrem', 'Buse', 'Melis',
  'Ceren', 'Naz', 'Yağmur', 'Defne', 'Derya', 'Esra', 'Gizem', 'Melisa', 'Sude', 'Aslı'
];
const MALE_BOT_NAMES = [
  'Ahmet', 'Mehmet', 'Mert', 'Can', 'Burak', 'Emre', 'Kerem', 'Kaan', 'Eren',
  'Yusuf', 'Mustafa', 'Ali', 'Arda', 'Berk', 'Emir', 'Furkan', 'Hakan', 'Oğuz', 'Onur', 'Tarık', 'Yiğit'
];
const FEMALE_BOT_SET = new Set(FEMALE_BOT_NAMES.map(n => n.toLocaleLowerCase('tr-TR')));
const BOT_NAMES = [...FEMALE_BOT_NAMES, ...MALE_BOT_NAMES];

function cleanBotBaseName(rawName) {
  return String(rawName || '')
    .replace(/\s*\(Bot\)\s*$/i, '')
    .replace(/^Bot\s+/i, '')
    .trim();
}

function getBotAvatarKey(name) {
  const base = cleanBotBaseName(name).toLocaleLowerCase('tr-TR');
  return FEMALE_BOT_SET.has(base) ? 'bot-kadin' : 'bot-erkek';
}
const ROUND_WAIT_MS = 15000;

function createDeck() {
  let deck = [];
  let id = 1;
  for (let set = 0; set < 2; set++) {
    for (const color of COLORS) {
      for (let num = 1; num <= 13; num++) {
        deck.push({ id: id++, color, num, isFakeJoker: false });
      }
    }
  }
  deck.push({ id: id++, color: 'joker', num: 0, isFakeJoker: true });
  deck.push({ id: id++, color: 'joker', num: 0, isFakeJoker: true });

  // 5 tam tur Fisher-Yates (Knuth) karıştırma
  for (let pass = 0; pass < 5; pass++) {
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
  }

  // Desteyi rastgele bir noktadan kes (alt ve üst yarıyı yer değiştir)
  const cutIdx = 1 + Math.floor(Math.random() * (deck.length - 1));
  deck = [...deck.slice(cutIdx), ...deck.slice(0, cutIdx)];
  return deck;
}

function generateRoomCode() {
  return Math.random().toString(36).substring(2, 6).toUpperCase();
}

function isOkey(tile, okey) {
  if (!tile || !okey || tile.isFakeJoker) return false;
  return tile.color === okey.color && tile.num === okey.num;
}

function getEffective(tile, okey) {
  if (tile.isFakeJoker) return { color: okey.color, num: okey.num, isWild: false };
  if (isOkey(tile, okey)) return { color: null, num: null, isWild: true };
  return { color: tile.color, num: tile.num, isWild: false };
}

function validateSet(tiles, okey, preserveOrder = false) {
  if (!Array.isArray(tiles) || tiles.length < 3) return { valid: false };
  const effs = tiles.map(t => ({ tile: t, ...getEffective(t, okey) }));
  const normals = effs.filter(e => !e.isWild);
  const wilds = effs.filter(e => e.isWild);
  if (normals.length === 0) return { valid: false };

  // Aynı renkten iki aynı sayı (ör: Mavi 11 + Mavi 11 + Okey) asla geçerli per olamaz
  const seenNormalKeys = new Set();
  for (const n of normals) {
    const key = `${n.color}-${n.num}`;
    if (seenNormalKeys.has(key)) return { valid: false };
    seenNormalKeys.add(key);
  }

  // 1. KÜT (Aynı sayı, farklı renkler)
  if (tiles.length <= 4) {
    const sameNum = normals.every(n => n.num === normals[0].num);
    const usedColors = new Set(normals.map(n => n.color));
    if (sameNum && usedColors.size === normals.length) {
      const missingColors = COLORS.filter(c => !usedColors.has(c));
      let mIdx = 0;
      const resolved = effs.map(e => {
        if (!e.isWild) return { color: e.color, num: e.num, isWild: false };
        return { color: missingColors[mIdx++] || null, num: normals[0].num, isWild: true };
      });
      return { valid: true, type: 'group', score: normals[0].num * tiles.length, orderedTiles: tiles, resolved };
    }
  }

  // 2. SERİ (Aynı renk, ardışık sayılar, 12-13-1 dönmesi yok)
  const sameColor = normals.every(n => n.color === normals[0].color);
  if (sameColor && tiles.length <= 13) {
    const color = normals[0].color;

    if (preserveOrder) {
      const firstNIdx = effs.findIndex(e => !e.isWild);
      const startNum = effs[firstNIdx].num - firstNIdx;
      if (startNum >= 1 && startNum + tiles.length - 1 <= 13) {
        let ok = true, sum = 0;
        const resolved = [];
        for (let i = 0; i < effs.length; i++) {
          const expected = startNum + i;
          if (!effs[i].isWild && effs[i].num !== expected) { ok = false; break; }
          sum += expected;
          resolved.push({ color, num: expected, isWild: effs[i].isWild });
        }
        if (ok) return { valid: true, type: 'run', score: sum, orderedTiles: tiles, resolved };
      }
    }

    const uniqueNums = new Set(normals.map(n => n.num));
    if (uniqueNums.size === normals.length) {
      const sortedNormals = [...normals].sort((a, b) => a.num - b.num);
      const minN = sortedNormals[0].num;
      const maxN = sortedNormals[sortedNormals.length - 1].num;
      const span = maxN - minN + 1;

      if (span <= tiles.length) {
        let extra = tiles.length - span;
        let endNum = Math.min(13, maxN + extra);
        let startNum = endNum - tiles.length + 1;
        if (startNum < 1) { startNum = 1; endNum = tiles.length; }

        const normalMap = new Map(sortedNormals.map(n => [n.num, n.tile]));
        let wIdx = 0, sum = 0;
        const orderedTiles = [], resolved = [];

        for (let num = startNum; num <= endNum; num++) {
          sum += num;
          if (normalMap.has(num)) {
            orderedTiles.push(normalMap.get(num));
            resolved.push({ color, num, isWild: false });
          } else if (wIdx < wilds.length) {
            orderedTiles.push(wilds[wIdx++].tile);
            resolved.push({ color, num, isWild: true });
          } else {
            return { valid: false };
          }
        }
        return { valid: true, type: 'run', score: sum, orderedTiles, resolved };
      }
    }
  }
  return { valid: false };
}

function validatePair(tiles, okey) {
  if (!Array.isArray(tiles) || tiles.length !== 2) return { valid: false };
  const e1 = getEffective(tiles[0], okey);
  const e2 = getEffective(tiles[1], okey);

  if (e1.isWild && e2.isWild) {
    return { valid: true, resolved: [{ color: okey.color, num: okey.num, isWild: true }, { color: okey.color, num: okey.num, isWild: true }] };
  }
  if (e1.isWild && !e2.isWild) {
    return { valid: true, resolved: [{ color: e2.color, num: e2.num, isWild: true }, { color: e2.color, num: e2.num, isWild: false }] };
  }
  if (!e1.isWild && e2.isWild) {
    return { valid: true, resolved: [{ color: e1.color, num: e1.num, isWild: false }, { color: e1.color, num: e1.num, isWild: true }] };
  }
  if (e1.color === e2.color && e1.num === e2.num) {
    return { valid: true, resolved: [{ color: e1.color, num: e1.num, isWild: false }, { color: e2.color, num: e2.num, isWild: false }] };
  }
  return { valid: false };
}

function isTileIslek(tile, openedSets, okey) {
  if (isOkey(tile, okey)) return false;
  const eff = getEffective(tile, okey);
  for (const s of openedSets) {
    if (s.type === 'pair') {
      if (s.resolved && s.resolved.some(r => r.isWild && r.color === eff.color && r.num === eff.num)) return true;
      continue;
    }
    if (s.type === 'run' && s.resolved.some(r => r.isWild && r.color === eff.color && r.num === eff.num)) return true;
    if (s.type === 'group' && s.tiles.length === 4 && s.resolved.some(r => r.isWild && r.color === eff.color && r.num === eff.num)) return true;
    if (validateSet([...s.tiles, tile], okey, false).valid) return true;
  }
  return false;
}

function sendToast(roomCode, message, type = 'info') {
  io.to(roomCode).emit('toast', { message, type });
}

function sendTableEvent(roomCode, message, style = 'open') {
  io.to(roomCode).emit('tableEvent', { message, style });
}

function clearTurnTimer(room) {
  if (room && room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }
}

function clearNextRoundTimer(room) {
  if (room && room.nextRoundTimer) {
    clearTimeout(room.nextRoundTimer);
    room.nextRoundTimer = null;
  }
}

function getLobbyList() {
  return Object.values(rooms)
    .filter(r => !r.started && !r.isPrivate && r.players.length < 4)
    .map(r => ({
      code: r.code,
      hostName: r.players[0] ? r.players[0].name : 'Oda',
      playerCount: r.players.length,
      katlamali: r.katlamali,
      esli: !!r.esli,
      maxRounds: r.maxRounds,
      turnDuration: r.turnDuration,
      hasPassword: !!r.password
    }));
}

function broadcastLobbyList() {
  io.emit('lobbyList', getLobbyList());
}

function removeOrBotPlayer(socket, intentional = false) {
  const code = socket.roomCode;
  if (!code || !rooms[code]) return;
  const room = rooms[code];
  const pIdx = room.players.findIndex(p => p.id === socket.id);
  socket.leave(code);
  socket.roomCode = null;
  if (pIdx === -1) return;

  if (!room.started) {
    const leaving = room.players[pIdx];
    room.players.splice(pIdx, 1);
    if (room.players.length === 0 || room.players.every(p => p.isBot)) {
      clearTurnTimer(room);
      clearNextRoundTimer(room);
      delete rooms[code];
    } else {
      if (room.hostId === leaving.id) {
        const nextHuman = room.players.find(p => !p.isBot);
        room.hostId = nextHuman ? nextHuman.id : null;
      }
      sendToast(code, `${leaving.name} odadan ayrıldı.`, 'info');
      broadcastRoom(code);
    }
  } else {
    const target = room.players[pIdx];
    const leavingName = target.originalName || target.name;
    target.id = 'bot_' + Math.random().toString(36).substring(2, 7);
    target.isBot = true;
    target.disconnected = !intentional;
    if (intentional) {
      const cleanLeaving = cleanBotBaseName(leavingName) || 'Oyuncu';
      target.token = null;
      target.customAvatar = null;
      target.avatarId = getBotAvatarKey(cleanLeaving);
      target.name = `${cleanLeaving} (Bot)`;
    } else {
      target.originalName = leavingName;
      target.originalAvatarId = target.originalAvatarId ?? target.avatarId;
      target.name = `${leavingName} (Bağlantı Koptu)`;
    }
    if (room.players.every(p => p.isBot && !p.token)) {
      clearTurnTimer(room);
      clearNextRoundTimer(room);
      delete rooms[code];
    } else {
      sendToast(code, intentional ? `${leavingName} ayrıldı, yerine bot geçti.` : `${leavingName} bağlantısı koptu, geçici bot devrede.`, 'info');
      if (room.turn === pIdx && !room.roundSummary) proceedTurn(code);
      else broadcastRoom(code);
    }
  }
  broadcastLobbyList();
}

function sanitizeCustomAvatar(raw) {
  if (typeof raw !== 'string') return null;
  if (!raw.startsWith('data:image/')) return null;
  if (raw.length > 60000) return null;
  return raw;
}

function broadcastRoom(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;
  const remainingMs = room.turnDeadline ? Math.max(0, room.turnDeadline - Date.now()) : room.turnDuration * 1000;
  const nextRoundRemainingMs = room.nextRoundDeadline ? Math.max(0, room.nextRoundDeadline - Date.now()) : 0;

  room.players.forEach((player, index) => {
    if (player.isBot) return;
    io.to(player.id).emit('roomState', {
      code: room.code,
      started: room.started,
      isPrivate: room.isPrivate,
      hasPassword: !!room.password,
      isHost: player.id === room.hostId,
      katlamali: room.katlamali,
      esli: !!room.esli,
      round: room.round,
      maxRounds: room.maxRounds,
      turnDuration: room.turnDuration,
      turnRemainingMs: remainingMs,
      nextRoundRemainingMs,
      minOpenScore: room.minOpenScore,
      minPairs: room.minPairs,
      myIndex: index,
      turn: room.turn,
      phase: room.phase,
      indicator: room.indicator,
      okey: room.okey,
      deckCount: room.deck.length,
      discards: room.discards,
      openedSets: room.openedSets,
      drawnFromDiscard: room.turn === index && room.drawnFromDiscard ? {
        tileId: room.drawnFromDiscard.tile.id,
        used: room.drawnFromDiscard.used,
        canReturn: !room.drawnFromDiscard.used && !room.openedThisTurn
      } : null,
      roundSummary: room.roundSummary,
      gameOver: room.gameOver,
      players: room.players.map((p, idx) => ({
        name: p.name,
        avatarId: p.avatarId,
        customAvatar: p.customAvatar || null,
        isBot: p.isBot,
        isHost: p.id === room.hostId,
        tileCount: p.hand.length,
        hasOpened: p.hasOpened,
        openedByPairs: p.openedByPairs,
        openedScore: p.openedScore || 0,
        openedPairCount: p.openedPairCount || 0,
        team: idx % 2,
        totalScore: p.totalScore,
        roundPenalty: p.roundPenalty,
        lastRoundScore: p.lastRoundScore ?? null,
        index: idx
      })),
      myHand: player.hand
    });
  });
}

function proceedTurn(roomCode) {
  const room = rooms[roomCode];
  if (!room || !room.started || room.roundSummary) return;
  clearTurnTimer(room);

  room.turnDeadline = Date.now() + room.turnDuration * 1000;
  broadcastRoom(roomCode);

  const activePlayer = room.players[room.turn];
  if (!activePlayer) return;

  if (activePlayer.isBot) {
    handleBotTurn(roomCode);
  } else {
    room.turnTimer = setTimeout(() => autoTimeoutPlay(roomCode), room.turnDuration * 1000);
  }
}

function autoTimeoutPlay(roomCode) {
  const room = rooms[roomCode];
  if (!room || !room.started || room.roundSummary) return;
  const pIdx = room.turn;
  const player = room.players[pIdx];
  if (!player || player.isBot) return;

  if (room.phase === 'draw') {
    if (room.deck.length === 0) return finishRound(room, null, 'deckEmpty');
    player.hand.push(room.deck.pop());
    room.phase = 'discard';
  }

  // Yandan taş aldıysa ama kullanmadıysa yerine bırakıp ortadan çek
  if (room.drawnFromDiscard && !room.drawnFromDiscard.used) {
    const rIdx = player.hand.findIndex(t => t.id === room.drawnFromDiscard.tile.id);
    if (rIdx !== -1) {
      const [ret] = player.hand.splice(rIdx, 1);
      room.discards[room.drawnFromDiscard.prevIdx].push(ret);
    }
    room.drawnFromDiscard = null;
    if (room.deck.length === 0) return finishRound(room, null, 'deckEmpty');
    player.hand.push(room.deck.pop());
  }

  // Güvenli bir taş seçip at
  let dIdx = player.hand.findIndex(t => !isOkey(t, room.okey) && !isTileIslek(t, room.openedSets, room.okey));
  if (dIdx === -1) dIdx = player.hand.findIndex(t => !isOkey(t, room.okey));
  if (dIdx === -1) dIdx = 0;

  const [discarded] = player.hand.splice(dIdx, 1);
  room.discards[pIdx].push(discarded);
  sendToast(roomCode, `⏱️ ${player.name} süresi doldu, otomatik taş atıldı!`, 'error');

  if (player.hand.length === 0) {
    return finishRound(room, pIdx, isOkey(discarded, room.okey) ? 'okey' : 'normal');
  }

  room.turn = (room.turn + 1) % 4;
  room.phase = 'draw';
  room.drawnFromDiscard = null;
  room.openedThisTurn = false;
  proceedTurn(roomCode);
}

function startNewRound(room) {
  clearTurnTimer(room);
  clearNextRoundTimer(room);
  room.nextRoundDeadline = null;
  const deck = createDeck();
  // Sahte okey olmayan taşlar arasından rastgele gösterge seç
  const validIndIndices = [];
  for (let i = 0; i < deck.length; i++) {
    if (!deck[i].isFakeJoker) validIndIndices.push(i);
  }
  const indIdx = validIndIndices[Math.floor(Math.random() * validIndIndices.length)];
  const indicator = deck.splice(indIdx, 1)[0];
  const okeyNum = indicator.num === 13 ? 1 : indicator.num + 1;

  room.indicator = indicator;
  room.okey = { color: indicator.color, num: okeyNum };
  room.deck = deck;
  room.discards = [[], [], [], []];
  room.openedSets = [];
  room.minOpenScore = 101;
  room.minPairs = 5;
  room.drawnFromDiscard = null;
  room.openedThisTurn = false;
  room.roundSummary = null;

  // 1. elde rastgele başlayan oyuncu; sonraki ellerde sağdaki oyuncuya (saat yönünün tersine) geçer
  if (room.round === 1 || typeof room.roundStarter !== 'number') {
    room.roundStarter = Math.floor(Math.random() * 4);
  } else {
    room.roundStarter = (room.roundStarter + 1) % 4;
  }
  room.turn = room.roundStarter;
  room.phase = 'discard';

  room.players.forEach((p, idx) => {
    p.hasOpened = false;
    p.openedByPairs = false;
    p.openedScore = 0;
    p.openedPairCount = 0;
    p.roundPenalty = 0;
    const count = idx === room.turn ? 22 : 21;
    p.hand = room.deck.splice(0, count);
  });

  room.started = true;
  proceedTurn(room.code);
}

function finishRound(room, winnerIdx, finishType = 'normal') {
  clearTurnTimer(room);
  clearNextRoundTimer(room);
  room.turnDeadline = null;
  const isDouble = finishType === 'okey' || finishType === 'elden' || finishType === 'cift';
  const results = [];

  room.players.forEach((p, idx) => {
    let endScore = 0;
    let note = '';

    if (idx === winnerIdx) {
      endScore = isDouble ? -202 : -101;
      if (finishType === 'okey') note = 'Okey Atarak Bitti (-202)';
      else if (finishType === 'elden') note = 'Elden Bitti (-202)';
      else if (finishType === 'cift') note = 'Çiftten Bitti (-202)';
      else note = 'Normal Bitti (-101)';
    } else {
      if (!p.hasOpened) {
        endScore = isDouble ? 404 : 202;
        note = isDouble ? 'El Açamadı x2 (+404)' : 'El Açamadı (+202)';
      } else {
        let handSum = 0;
        p.hand.forEach(t => {
          if (isOkey(t, room.okey)) handSum += 101;
          else if (t.isFakeJoker) handSum += room.okey.num;
          else handSum += t.num;
        });
        let mult = 1;
        if (isDouble) mult *= 2;
        if (p.openedByPairs) mult *= 2;
        endScore = handSum * mult;
        note = `Kalan: ${handSum}${mult > 1 ? ` x${mult}` : ''}`;
      }
    }

    const totalRound = endScore + p.roundPenalty;
    p.totalScore += totalRound;
    p.lastRoundScore = totalRound;

    results.push({
      index: idx,
      name: p.name,
      endScore,
      islekPenalty: p.roundPenalty,
      totalRound,
      totalScore: p.totalScore,
      note,
      isWinner: idx === winnerIdx
    });
  });

  room.gameOver = room.round >= room.maxRounds;
  room.nextRoundDeadline = room.gameOver ? null : (Date.now() + ROUND_WAIT_MS);
  room.roundSummary = {
    round: room.round,
    maxRounds: room.maxRounds,
    winnerName: winnerIdx !== null ? room.players[winnerIdx].name : 'Ortada Taş Bitti',
    finishType,
    results
  };

  if (!room.gameOver) {
    room.nextRoundTimer = setTimeout(() => {
      if (!rooms[room.code] || !room.roundSummary || room.gameOver) return;
      room.round += 1;
      startNewRound(room);
    }, ROUND_WAIT_MS);
  }

  broadcastRoom(room.code);
}

function findBotSets(hand, okey) {
  let rem = hand.filter(t => !isOkey(t, okey) && !t.isFakeJoker);
  let sets = [];

  COLORS.forEach(c => {
    let ct = rem.filter(t => t.color === c).sort((a, b) => a.num - b.num);
    let uniq = [];
    ct.forEach(t => { if (!uniq.some(u => u.num === t.num)) uniq.push(t); });
    let run = [];
    for (let i = 0; i < uniq.length; i++) {
      if (run.length === 0 || uniq[i].num === run[run.length - 1].num + 1) run.push(uniq[i]);
      else {
        if (run.length >= 3) {
          sets.push(run);
          const ids = new Set(run.map(x => x.id));
          rem = rem.filter(x => !ids.has(x.id));
        }
        run = [uniq[i]];
      }
    }
    if (run.length >= 3) {
      sets.push(run);
      const ids = new Set(run.map(x => x.id));
      rem = rem.filter(x => !ids.has(x.id));
    }
  });

  for (let num = 13; num >= 1; num--) {
    let sn = rem.filter(t => t.num === num);
    let dc = [];
    sn.forEach(t => { if (!dc.some(d => d.color === t.color)) dc.push(t); });
    if (dc.length >= 3) {
      sets.push(dc);
      const ids = new Set(dc.map(x => x.id));
      rem = rem.filter(x => !ids.has(x.id));
    }
  }

  return { sets, total: sets.flat().reduce((s, t) => s + t.num, 0) };
}

function handleBotTurn(roomCode) {
  const room = rooms[roomCode];
  if (!room || !room.started || room.roundSummary) return;
  const current = room.players[room.turn];
  if (!current || !current.isBot) return;

  // Gerçekçi bot düşünme süresi: 10-25sn arası (oda tur süresine göre güvenli orantılanır)
  const maxSafeMs = Math.max(4000, (room.turnDuration - 4) * 1000);
  const maxBotMs = Math.min(25000, maxSafeMs);
  const minBotMs = Math.min(10000, Math.floor(maxBotMs * 0.55));
  const totalThinkMs = Math.floor(minBotMs + Math.random() * Math.max(1000, maxBotMs - minBotMs));
  const drawDelayMs = room.phase === 'draw' ? Math.floor(totalThinkMs * 0.35) : 0;
  const discardDelayMs = Math.max(1500, totalThinkMs - drawDelayMs);

  room.turnTimer = setTimeout(() => {
    if (!rooms[roomCode] || room.roundSummary) return;
    if (room.phase === 'draw') {
      if (room.deck.length === 0) return finishRound(room, null, 'deckEmpty');
      current.hand.push(room.deck.pop());
      room.phase = 'discard';
      room.openedThisTurn = false;
      broadcastRoom(roomCode);
    }

    room.turnTimer = setTimeout(() => {
      if (!rooms[roomCode] || room.roundSummary) return;

      const { sets, total } = findBotSets(current.hand, room.okey);
      if (!current.hasOpened && total >= room.minOpenScore && sets.length > 0) {
        const usedIds = new Set(sets.flat().map(t => t.id));
        if (current.hand.length - usedIds.size >= 1) {
          sets.forEach(grp => {
            const v = validateSet(grp, room.okey, false);
            if (v.valid) room.openedSets.push({ owner: current.name, type: v.type, tiles: v.orderedTiles, resolved: v.resolved });
          });
          current.hand = current.hand.filter(t => !usedIds.has(t.id));
          current.hasOpened = true;
          current.openedScore = total;
          room.openedThisTurn = true;
          if (room.katlamali) room.minOpenScore = total + 1;
          sendTableEvent(roomCode, `${current.name} ${total} puan ile el açtı`, 'open');
        }
      }

      // Elini açmış botun taş atmadan önce masadaki perlere uygun işlek taşlarını işlemesi
      if (current.hasOpened && room.openedSets.length > 0 && current.hand.length > 1) {
        let botAddedCount = 0;
        let progress = true;
        while (progress && current.hand.length > 1) {
          progress = false;
          for (let hIdx = 0; hIdx < current.hand.length; hIdx++) {
            if (current.hand.length <= 1) break;
            const cand = current.hand[hIdx];
            const eff = getEffective(cand, room.okey);
            let placedOnSet = false;

            // 1) Masadaki perden Okey çalma kontrolü
            if (!eff.isWild) {
              for (const target of room.openedSets) {
                if (!target.resolved) continue;
                const canSteal = (target.type === 'run' || target.type === 'pair') || (target.type === 'group' && target.tiles.length === 4);
                if (!canSteal) continue;
                const wildPos = target.resolved.findIndex(r => r.isWild && r.color === eff.color && r.num === eff.num);
                if (wildPos !== -1) {
                  const stolenOkey = target.tiles[wildPos];
                  target.tiles[wildPos] = cand;
                  target.resolved[wildPos].isWild = false;
                  current.hand.splice(hIdx, 1, stolenOkey);
                  sendTableEvent(roomCode, `🌟 ${current.name} yerdeki Okey'i aldı!`, 'okey');
                  placedOnSet = true;
                  botAddedCount++;
                  progress = true;
                  break;
                }
              }
            }
            if (placedOnSet) break;

            // 2) Uygun seri veya renk perine taş ekleme (Okey'i gereksiz harcama)
            if (!eff.isWild) {
              for (const target of room.openedSets) {
                if (target.type === 'pair') continue;
                const res = validateSet([...target.tiles, cand], room.okey, false);
                if (res.valid) {
                  target.tiles = res.orderedTiles;
                  target.resolved = res.resolved;
                  current.hand.splice(hIdx, 1);
                  botAddedCount++;
                  placedOnSet = true;
                  progress = true;
                  break;
                }
              }
            }
            if (placedOnSet) break;
          }
        }
        if (botAddedCount > 0) {
          const msg = `${current.name} masaya ${botAddedCount} işlek taş ekledi.`;
          sendToast(roomCode, `➕ ${msg}`, 'info');
          io.to(roomCode).emit('chatMessage', { sender: 'Sistem', text: msg, isSystem: true, time: new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) });
          broadcastRoom(roomCode);
        }
      }

      let discardIdx = current.hand.findIndex(t => !isOkey(t, room.okey) && !isTileIslek(t, room.openedSets, room.okey));
      if (discardIdx === -1) discardIdx = current.hand.findIndex(t => !isOkey(t, room.okey));
      if (discardIdx === -1) discardIdx = 0;

      const [discarded] = current.hand.splice(discardIdx, 1);
      room.discards[room.turn].push(discarded);

      if (current.hand.length === 0) {
        const fType = isOkey(discarded, room.okey) ? 'okey' : (room.openedThisTurn ? 'elden' : 'normal');
        return finishRound(room, room.turn, fType);
      }

      room.turn = (room.turn + 1) % 4;
      room.phase = 'draw';
      room.drawnFromDiscard = null;
      room.openedThisTurn = false;
      proceedTurn(roomCode);
    }, discardDelayMs);
  }, drawDelayMs);
}

io.on('connection', (socket) => {
  socket.emit('lobbyList', getLobbyList());

  socket.on('getLobbyList', () => {
    socket.emit('lobbyList', getLobbyList());
  });

  socket.on('createRoom', (payload) => {
    const data = typeof payload === 'string' ? { playerName: payload } : (payload || {});
    const cleanName = (data.playerName || '').toString().trim().slice(0, 14) || 'Oyuncu 1';
    const avatarId = Number.isInteger(Number(data.avatarId)) ? Number(data.avatarId) : 0;
    const customAvatar = sanitizeCustomAvatar(data.customAvatar);
    const parsedDur = parseInt(data.turnDuration, 10);
    const turnDuration = Number.isFinite(parsedDur) ? Math.max(10, Math.min(180, parsedDur)) : 30;
    const parsedRounds = parseInt(data.maxRounds, 10);
    const maxRounds = Number.isFinite(parsedRounds) ? Math.max(1, Math.min(20, parsedRounds)) : 5;
    const isPrivate = !!data.isPrivate;
    const esli = !!data.esli;
    const password = isPrivate ? (data.password || '').toString().trim().slice(0, 16) : '';
    const token = (data.token || '').toString().trim().slice(0, 40) || ('tok_' + Math.random().toString(36).substring(2, 12));

    const code = generateRoomCode();
    rooms[code] = {
      code,
      hostId: socket.id,
      isPrivate,
      password,
      started: false,
      katlamali: !!data.katlamali,
      esli,
      maxRounds,
      turnDuration,
      turnDeadline: null,
      turnTimer: null,
      nextRoundDeadline: null,
      nextRoundTimer: null,
      round: 1,
      minOpenScore: 101,
      minPairs: 5,
      players: [{
        id: socket.id,
        token,
        name: cleanName,
        originalName: cleanName,
        avatarId,
        originalAvatarId: avatarId,
        customAvatar,
        originalCustomAvatar: customAvatar,
        isBot: false,
        disconnected: false,
        hand: [],
        hasOpened: false,
        openedByPairs: false,
        openedScore: 0,
        openedPairCount: 0,
        totalScore: 0,
        roundPenalty: 0,
        lastRoundScore: null
      }],
      deck: [],
      discards: [[], [], [], []],
      openedSets: [],
      indicator: null,
      okey: null,
      turn: 0,
      phase: 'discard',
      drawnFromDiscard: null,
      openedThisTurn: false,
      roundSummary: null,
      gameOver: false
    };
    socket.join(code);
    socket.roomCode = code;
    broadcastRoom(code);
    broadcastLobbyList();
  });

  socket.on('joinRoom', (payload) => {
    const data = payload || {};
    const roomCode = (data.code || '').toString().toUpperCase().trim();
    const room = rooms[roomCode];
    if (!room) return socket.emit('toast', { message: 'Oda bulunamadı!', type: 'error' });
    if (room.started) return socket.emit('toast', { message: 'Bu oyun çoktan başladı!', type: 'error' });
    if (room.players.length >= 4) return socket.emit('toast', { message: 'Oda dolu (4/4)!', type: 'error' });
    if (room.password) {
      const enteredPwd = (data.password || '').toString().trim();
      if (!enteredPwd) return socket.emit('needPassword', { code: roomCode });
      if (enteredPwd !== room.password) return socket.emit('toast', { message: 'Hatalı oda şifresi!', type: 'error' });
    }

    const cleanName = (data.playerName || '').toString().trim().slice(0, 14) || `Oyuncu ${room.players.length + 1}`;
    const avatarId = Number.isInteger(Number(data.avatarId)) ? Number(data.avatarId) : (room.players.length % 6);
    const customAvatar = sanitizeCustomAvatar(data.customAvatar);
    const token = (data.token || '').toString().trim().slice(0, 40) || ('tok_' + Math.random().toString(36).substring(2, 12));

    room.players.push({
      id: socket.id,
      token,
      name: cleanName,
      originalName: cleanName,
      avatarId,
      originalAvatarId: avatarId,
      customAvatar,
      originalCustomAvatar: customAvatar,
      isBot: false,
      disconnected: false,
      hand: [],
      hasOpened: false,
      openedByPairs: false,
      openedScore: 0,
      openedPairCount: 0,
      totalScore: 0,
      roundPenalty: 0,
      lastRoundScore: null
    });
    socket.join(roomCode);
    socket.roomCode = roomCode;
    broadcastRoom(roomCode);
    broadcastLobbyList();
  });

  socket.on('reconnectRoom', ({ code, token }) => {
    const roomCode = (code || '').toString().toUpperCase().trim();
    const room = rooms[roomCode];
    if (!room || !token) return socket.emit('reconnectFailed');
    const pIdx = room.players.findIndex(p => p.token && p.token === token);
    if (pIdx === -1) return socket.emit('reconnectFailed');

    const p = room.players[pIdx];
    p.id = socket.id;
    p.isBot = false;
    p.disconnected = false;
    if (p.originalName) p.name = p.originalName;
    if (p.originalAvatarId !== undefined) p.avatarId = p.originalAvatarId;
    if (p.originalCustomAvatar !== undefined) p.customAvatar = p.originalCustomAvatar;

    socket.join(roomCode);
    socket.roomCode = roomCode;
    sendToast(roomCode, `${p.name} oyuna geri döndü.`, 'success');
    broadcastRoom(roomCode);
  });

  socket.on('addBot', () => {
    const room = rooms[socket.roomCode];
    if (!room || room.started || room.players.length >= 4) return;
    const usedBases = new Set(room.players.map(p => cleanBotBaseName(p.name).toLocaleLowerCase('tr-TR')));
    const availableNames = BOT_NAMES.filter(n => !usedBases.has(n.toLocaleLowerCase('tr-TR')));
    const pool = availableNames.length > 0 ? availableNames : BOT_NAMES;
    const chosenBase = pool[Math.floor(Math.random() * pool.length)];
    room.players.push({
      id: 'bot_' + Math.random().toString(36).substring(2, 7),
      name: `${chosenBase} (Bot)`,
      avatarId: getBotAvatarKey(chosenBase),
      isBot: true,
      hand: [],
      hasOpened: false,
      openedByPairs: false,
      totalScore: 0,
      roundPenalty: 0,
      lastRoundScore: null
    });
    broadcastRoom(room.code);
    broadcastLobbyList();
  });

  socket.on('startGame', () => {
    const room = rooms[socket.roomCode];
    if (!room || room.started || room.players.length !== 4) return;
    room.round = 1;
    room.gameOver = false;
    room.players.forEach(p => { p.totalScore = 0; p.lastRoundScore = null; });
    startNewRound(room);
    broadcastLobbyList();
  });

  socket.on('kickPlayer', ({ targetIndex }) => {
    const room = rooms[socket.roomCode];
    if (!room || room.started || socket.id !== room.hostId) return;
    const idx = Number(targetIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= room.players.length) return;
    const target = room.players[idx];
    if (!target || target.id === socket.id) return;

    room.players.splice(idx, 1);
    if (!target.isBot) {
      const tSock = io.sockets.sockets.get(target.id);
      if (tSock) {
        tSock.leave(room.code);
        tSock.roomCode = null;
        tSock.emit('kicked', { message: 'Oda sahibi tarafından odadan çıkarıldın.' });
      }
    }
    sendToast(room.code, `🚫 ${target.name} odadan çıkarıldı.`, 'info');
    broadcastRoom(room.code);
    broadcastLobbyList();
  });

  socket.on('chatMessage', ({ text }) => {
    const room = rooms[socket.roomCode];
    if (!room) return;
    const player = room.players.find(p => p.id === socket.id);
    if (!player) return;
    const clean = (text || '').toString().trim().slice(0, 140);
    if (!clean) return;
    io.to(room.code).emit('chatMessage', { sender: player.name, text: clean, isSystem: false });
  });

  socket.on('leaveRoom', () => {
    removeOrBotPlayer(socket, true);
    socket.emit('leftRoom');
  });

  socket.on('nextRound', () => {
    const room = rooms[socket.roomCode];
    if (!room || !room.roundSummary) return;
    if (!room.gameOver && room.nextRoundDeadline && Date.now() < room.nextRoundDeadline) return;
    if (room.gameOver) {
      room.round = 1;
      room.gameOver = false;
      room.players.forEach(p => { p.totalScore = 0; p.lastRoundScore = null; });
    } else {
      room.round += 1;
    }
    startNewRound(room);
  });

  socket.on('drawFromDeck', () => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.roundSummary) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'draw') return;

    if (room.deck.length === 0) return finishRound(room, null, 'deckEmpty');

    room.players[pIdx].hand.push(room.deck.pop());
    room.phase = 'discard';
    room.drawnFromDiscard = null;
    room.openedThisTurn = false;
    broadcastRoom(room.code);
  });

  socket.on('drawFromDiscard', () => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.roundSummary) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'draw') return;

    const prevIdx = (pIdx + 3) % 4;
    if (room.discards[prevIdx].length === 0) return;

    const tile = room.discards[prevIdx].pop();
    room.players[pIdx].hand.push(tile);
    room.phase = 'discard';
    room.drawnFromDiscard = { tile, prevIdx, used: false };
    room.openedThisTurn = false;
    socket.emit('toast', { message: 'Yandan taş aldın! El açmalı veya taşı işlemelisin (yoksa Geri Bırak).', type: 'info' });
    broadcastRoom(room.code);
  });

  socket.on('returnDiscard', () => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.roundSummary) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'discard' || !room.drawnFromDiscard) return;
    if (room.drawnFromDiscard.used || room.openedThisTurn) {
      return socket.emit('toast', { message: 'El açtıktan sonra geri bırakamazsın!', type: 'error' });
    }

    const hand = room.players[pIdx].hand;
    const tIdx = hand.findIndex(t => t.id === room.drawnFromDiscard.tile.id);
    if (tIdx !== -1) {
      const [returned] = hand.splice(tIdx, 1);
      room.discards[room.drawnFromDiscard.prevIdx].push(returned);
      room.drawnFromDiscard = null;
      room.phase = 'draw';
      broadcastRoom(room.code);
    }
  });

  socket.on('openHand', ({ sets }) => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.roundSummary) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'discard') return;

    const player = room.players[pIdx];
    const handMap = new Map(player.hand.map(t => [t.id, t]));
    const usedIds = new Set();
    const validated = [];
    let totalScore = 0;

    for (const rawSet of (sets || [])) {
      const realTiles = [];
      for (const t of rawSet) {
        if (!handMap.has(t.id) || usedIds.has(t.id)) return socket.emit('toast', { message: 'Geçersiz taş seçimi!', type: 'error' });
        usedIds.add(t.id);
        realTiles.push(handMap.get(t.id));
      }
      const res = validateSet(realTiles, room.okey, true);
      if (!res.valid) return socket.emit('toast', { message: 'Istakadaki perlerden biri kurala uygun değil!', type: 'error' });
      validated.push(res);
      totalScore += res.score;
    }
    if (validated.length === 0) return;

    if (!player.hasOpened) {
      if (totalScore < room.minOpenScore) {
        return socket.emit('toast', { message: `El açmak için en az ${room.minOpenScore} puan lazım! (Şu an: ${totalScore})`, type: 'error' });
      }
      player.hasOpened = true;
      player.openedByPairs = false;
      player.openedScore = totalScore;
      room.openedThisTurn = true;
      if (room.katlamali) room.minOpenScore = totalScore + 1;
      sendTableEvent(room.code, `${player.name} ${totalScore} puan ile el açtı`, 'open');
    } else {
      if (player.openedByPairs) {
        return socket.emit('toast', { message: 'Çiftten açtığın için seri indiremezsin (işlek atabilir veya çift açabilirsin)!', type: 'error' });
      }
      sendTableEvent(room.code, `✨ ${player.name} Yeni Per İndirdi (${totalScore}p)!`, 'open');
    }

    if (room.drawnFromDiscard && (room.openedThisTurn || usedIds.has(room.drawnFromDiscard.tile.id))) {
      room.drawnFromDiscard.used = true;
    }

    player.hand = player.hand.filter(t => !usedIds.has(t.id));
    validated.forEach(v => {
      room.openedSets.push({ owner: player.name, type: v.type, tiles: v.orderedTiles, resolved: v.resolved });
    });

    if (player.hand.length === 0) return finishRound(room, pIdx, room.openedThisTurn ? 'elden' : 'normal');
    broadcastRoom(room.code);
  });

  // 5 ÇİFT AÇMA
  socket.on('openPairs', ({ pairs }) => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.roundSummary) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'discard') return;

    const player = room.players[pIdx];
    const handMap = new Map(player.hand.map(t => [t.id, t]));
    const usedIds = new Set();
    const validated = [];

    for (const pair of (pairs || [])) {
      const realTiles = [];
      for (const t of pair) {
        if (!handMap.has(t.id) || usedIds.has(t.id)) return;
        usedIds.add(t.id);
        realTiles.push(handMap.get(t.id));
      }
      const res = validatePair(realTiles, room.okey);
      if (!res.valid) return socket.emit('toast', { message: 'Geçersiz çift tespit edildi!', type: 'error' });
      validated.push({ tiles: realTiles, resolved: res.resolved });
    }

    if (validated.length === 0) return;

    if (!player.hasOpened) {
      if (validated.length < room.minPairs) {
        return socket.emit('toast', { message: `Çift açmak için en az ${room.minPairs} çift gerekli! (Şu an: ${validated.length})`, type: 'error' });
      }
      player.hasOpened = true;
      player.openedByPairs = true;
      player.openedPairCount = validated.length;
      room.openedThisTurn = true;
      if (room.katlamali) room.minPairs = validated.length + 1;
      sendTableEvent(room.code, `${player.name} ${validated.length} çift ile el açtı`, 'pairs');
    } else if (!player.openedByPairs) {
      return socket.emit('toast', { message: 'Seriden açtıktan sonra çift indiremezsin!', type: 'error' });
    } else {
      sendTableEvent(room.code, `💎 ${player.name} Yeni Çift İndirdi!`, 'pairs');
    }

    if (room.drawnFromDiscard && (room.openedThisTurn || usedIds.has(room.drawnFromDiscard.tile.id))) {
      room.drawnFromDiscard.used = true;
    }

    player.hand = player.hand.filter(t => !usedIds.has(t.id));
    validated.forEach(v => {
      room.openedSets.push({ owner: player.name, type: 'pair', tiles: v.tiles, resolved: v.resolved });
    });

    if (player.hand.length === 0) return finishRound(room, pIdx, 'cift');
    broadcastRoom(room.code);
  });

  // İŞLEK TAŞ EKLEME VE OKEY ÇALMA
  socket.on('addTileToSet', ({ tileId, setIndex }) => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.roundSummary) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'discard') return;

    const player = room.players[pIdx];
    if (!player.hasOpened) return socket.emit('toast', { message: 'Önce elini (101 veya 5 Çift) açmalısın!', type: 'error' });

    const target = room.openedSets[setIndex];
    if (!target) return;

    const tIdx = player.hand.findIndex(t => t.id === tileId);
    if (tIdx === -1) return;
    const tile = player.hand[tIdx];
    const eff = getEffective(tile, room.okey);

    if (!eff.isWild && target.resolved) {
      const canSteal = (target.type === 'run' || target.type === 'pair') || (target.type === 'group' && target.tiles.length === 4);
      if (canSteal) {
        const wildPos = target.resolved.findIndex(r => r.isWild && r.color === eff.color && r.num === eff.num);
        if (wildPos !== -1) {
          const stolenOkey = target.tiles[wildPos];
          target.tiles[wildPos] = tile;
          target.resolved[wildPos].isWild = false;
          player.hand.splice(tIdx, 1, stolenOkey);
          if (room.drawnFromDiscard && room.drawnFromDiscard.tile.id === tile.id) room.drawnFromDiscard.used = true;
          sendTableEvent(room.code, `🌟 ${player.name} Yerdeki OKEY'i Çaldı!`, 'okey');
          return broadcastRoom(room.code);
        }
      }
    }

    if (target.type === 'pair') {
      return socket.emit('toast', { message: 'Çiftlerin üzerine sadece Okey çalınabilir!', type: 'error' });
    }

    const res = validateSet([...target.tiles, tile], room.okey, false);
    if (!res.valid) return socket.emit('toast', { message: 'Bu taş bu pere uymuyor!', type: 'error' });

    target.tiles = res.orderedTiles;
    target.resolved = res.resolved;
    player.hand.splice(tIdx, 1);

    if (room.drawnFromDiscard && room.drawnFromDiscard.tile.id === tile.id) room.drawnFromDiscard.used = true;
    if (player.hand.length === 0) {
      return finishRound(room, pIdx, player.openedByPairs ? 'cift' : (room.openedThisTurn ? 'elden' : 'normal'));
    }

    sendToast(room.code, `➕ ${player.name} işlek taş ekledi.`, 'info');
    broadcastRoom(room.code);
  });

  socket.on('discardTile', (tileId) => {
    const room = rooms[socket.roomCode];
    if (!room || !room.started || room.roundSummary) return;
    const pIdx = room.players.findIndex(p => p.id === socket.id);
    if (pIdx !== room.turn || room.phase !== 'discard') return;

    const player = room.players[pIdx];

    if (room.drawnFromDiscard && !room.drawnFromDiscard.used) {
      return socket.emit('toast', { message: 'Yandan taş aldın! Açmadan/işlemeden atamazsın (Geri Bırak kullan).', type: 'error' });
    }
    if (room.drawnFromDiscard && room.drawnFromDiscard.tile.id === tileId && player.hand.length > 1) {
      return socket.emit('toast', { message: 'Yandan aldığın taşın aynısını atamazsın!', type: 'error' });
    }

    const tIdx = player.hand.findIndex(t => t.id === tileId);
    if (tIdx === -1) return;

    const [discarded] = player.hand.splice(tIdx, 1);
    room.discards[pIdx].push(discarded);

    if (player.hand.length === 0) {
      let fType = 'normal';
      if (isOkey(discarded, room.okey)) fType = 'okey';
      else if (player.openedByPairs) fType = 'cift';
      else if (room.openedThisTurn) fType = 'elden';
      return finishRound(room, pIdx, fType);
    }

    if (isTileIslek(discarded, room.openedSets, room.okey)) {
      player.roundPenalty += 101;
      sendTableEvent(room.code, `⚠️ CEZA! ${player.name} işlek taş attı (+101)!`, 'penalty');
    } else if (isOkey(discarded, room.okey)) {
      player.roundPenalty += 101;
      sendTableEvent(room.code, `⚠️ CEZA! ${player.name} bitmeden Okey attı (+101)!`, 'penalty');
    }

    room.turn = (room.turn + 1) % 4;
    room.phase = 'draw';
    room.drawnFromDiscard = null;
    room.openedThisTurn = false;
    proceedTurn(room.code);
  });

  socket.on('disconnect', () => {
    removeOrBotPlayer(socket, false);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`101 Okey Sunucusu ${PORT} portunda çalışıyor!`));

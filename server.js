const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

const rooms = {};
const COLORS = ['red', 'black', 'blue', 'yellow'];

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

  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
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

// Per (Seri veya Küt) doğrulama, puanlama ve Okey çözümleme
function validateSet(tiles, okey, preserveOrder = false) {
  if (!Array.isArray(tiles) || tiles.length < 3) return { valid: false };
  const effs = tiles.map(t => ({ tile: t, ...getEffective(t, okey) }));
  const normals = effs.filter(e => !e.isWild);
  const wilds = effs.filter(e => e.isWild);

  if (normals.length === 0) return { valid: false };

  // 1. KÜT (Aynı sayı, farklı renkler, max 4 taş)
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
      return {
        valid: true,
        type: 'group',
        score: normals[0].num * tiles.length,
        orderedTiles: tiles,
        resolved
      };
    }
  }

  // 2. SERİ (Aynı renk, ardışık sayılar, 12-13-1 dönmesi YOK)
  const sameColor = normals.every(n => n.color === normals[0].color);
  if (sameColor && tiles.length <= 13) {
    const color = normals[0].color;

    // Önce oyuncunun dizdiği sırayı dene (Okey'i sola mı sağa mı koyduğunu korumak için)
    if (preserveOrder) {
      const firstNIdx = effs.findIndex(e => !e.isWild);
      const startNum = effs[firstNIdx].num - firstNIdx;
      if (startNum >= 1 && startNum + tiles.length - 1 <= 13) {
        let ok = true;
        let sum = 0;
        const resolved = [];
        for (let i = 0; i < effs.length; i++) {
          const expected = startNum + i;
          if (!effs[i].isWild && effs[i].num !== expected) {
            ok = false;
            break;
          }
          sum += expected;
          resolved.push({ color, num: expected, isWild: effs[i].isWild });
        }
        if (ok) {
          return { valid: true, type: 'run', score: sum, orderedTiles: tiles, resolved };
        }
      }
    }

    // Esnek sıralama (İşlek taş eklerken otomatik doğru uca yerleşir)
    const uniqueNums = new Set(normals.map(n => n.num));
    if (uniqueNums.size === normals.length) {
      const sortedNormals = [...normals].sort((a, b) => a.num - b.num);
      const minN = sortedNormals[0].num;
      const maxN = sortedNormals[sortedNormals.length - 1].num;
      const span = maxN - minN + 1;

      if (span <= tiles.length) {
        // Kalan wild'ları önce yüksek tarafa (13'e kadar), sonra düşük tarafa (1'e kadar) ekle
        let extra = tiles.length - span;
        let endNum = Math.min(13, maxN + extra);
        let startNum = endNum - tiles.length + 1;
        if (startNum < 1) {
          startNum = 1;
          endNum = tiles.length;
        }

        const normalMap = new Map(sortedNormals.map(n => [n.num, n.tile]));
        let wIdx = 0;
        const orderedTiles = [];
        const resolved = [];
        let sum = 0;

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

// Bir taşın masadaki açık perlerden herhangi birine işleyip işlemediğini kontrol et
function isTileIslek(tile, openedSets, okey) {
  if (isOkey(tile, okey)) return false; // Okey işlek kontrolüne ayrı bakılır
  const eff = getEffective(tile, okey);

  for (const s of openedSets) {
    if (s.type === 'pair') {
      // Çiftte okey varsa ve gerçek taşı gelirse çalınabilir -> işlek sayılır
      if (s.resolved && s.resolved.some(r => r.isWild && r.color === eff.color && r.num === eff.num)) {
        return true;
      }
      continue;
    }
    // Okey çalma durumu
    if (s.type === 'run' && s.resolved.some(r => r.isWild && r.color === eff.color && r.num === eff.num)) {
      return true;
    }
    if (s.type === 'group' && s.tiles.length === 4 && s.resolved.some(r => r.isWild && r.color === eff.color && r.num === eff.num)) {
      return true;
    }
    // Normal ekleme durumu
    const check = validateSet([...s.tiles, tile], okey, false);
    if (check.valid) return true;
  }
  return false;
}

function sendToast(roomCode, message, type = 'info') {
  io.to(roomCode).emit('toast', { message, type });
}

function broadcastRoom(roomCode) {
  const room = rooms[roomCode];
  if (!room) return;

  room.players.forEach((player, index) => {
    if (player.isBot) return;
    io.to(player.id).emit('roomState', {
      code: room.code,
      started: room.started,
      katlamali: room.katlamali,
      round: room.round,
      maxRounds: room.maxRounds,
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
        isBot: p.isBot,
        tileCount: p.hand.length,
        hasOpened: p.hasOpened,
        openedByPairs: p.openedByPairs,
        totalScore: p.totalScore,
        roundPenalty: p.roundPenalty,
        index: idx
      })),
      myHand: player.hand
    });
  });
}

function startNewRound(room) {
  const deck = createDeck();
  const indIdx = deck.findIndex(t => !t.isFakeJoker);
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
  room.turn = (room.round - 1) % 4;
  room.phase = 'discard';

  room.players.forEach((p, idx) => {
    p.hasOpened = false;
    p.openedByPairs = false;
    p.roundPenalty = 0;
    const count = idx === room.turn ? 22 : 21;
    p.hand = room.deck.splice(0, count);
  });

  room.started = true;
  broadcastRoom(room.code);
  handleBotTurn(room.code);
}

function finishRound(room, winnerIdx, finishType = 'normal') {
  // finishType: 'normal' | 'okey' | 'elden' | 'cift' | 'deckEmpty'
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
        note = `Kalan: ${handSum}${mult > 1 ? ` x\${mult}` : ''}`;
      }
    }

    const totalRound = endScore + p.roundPenalty;
    p.totalScore += totalRound;

    results.push({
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
  room.roundSummary = {
    round: room.round,
    maxRounds: room.maxRounds,
    winnerName: winnerIdx !== null ? room.players[winnerIdx].name : 'Ortada Taş Bitti',
    finishType,
    results
  };

  broadcastRoom(room.code);
}

// Botlar için basit otomatik seri bulucu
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

  const total = sets.flat().reduce((s, t) => s + t.num, 0);
  return { sets, total };
}

function handleBotTurn(roomCode) {
  const room = rooms[roomCode];
  if (!room || !room.started || room.roundSummary) return;
  const current = room.players[room.turn];
  if (!current || !current.isBot) return;

  setTimeout(() => {
    if (!rooms[roomCode] || room.roundSummary) return;
    if (room.phase === 'draw') {
      if (room.deck.length === 0) return finishRound(room, null, 'deckEmpty');
      current.hand.push(room.deck

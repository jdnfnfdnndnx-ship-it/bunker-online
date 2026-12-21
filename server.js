'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',') : true },
  maxHttpBufferSize: 1e6
});

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

const rooms = new Map();
const MAX_PLAYERS = 12;
const MAX_MESSAGES = 100;

const characterPools = {
  profession: ['Врач-терапевт', 'Инженер-электрик', 'Учитель истории', 'Повар', 'Ветеринар', 'Программист', 'Спасатель', 'Агроном', 'Механик', 'Психолог', 'Строитель', 'Химик', 'Водитель автобуса', 'Археолог'],
  health: ['Полностью здоров', 'Аллергия на пыльцу', 'Плохое зрение', 'Старая травма колена', 'Непереносимость лактозы', 'Нуждается в очках', 'Здоров, но быстро устаёт', 'Хроническая мигрень'],
  age: ['19 лет', '22 года', '25 лет', '28 лет', '31 год', '34 года', '38 лет', '42 года', '47 лет', '53 года', '59 лет'],
  hobby: ['Ремонтирует технику', 'Выращивает растения', 'Играет на гитаре', 'Занимается ориентированием', 'Готовит сложные блюда', 'Изучает языки', 'Разбирается в первой помощи', 'Пишет книги', 'Занимается столярным делом', 'Наблюдает за звёздами'],
  luggage: ['Аптечка и набор инструментов', 'Семена овощей', 'Радиоприёмник', 'Запас консервов', 'Книги по медицине', 'Фильтр для воды', 'Палатка и спальный мешок', 'Набор посуды', 'Старая карта местности', 'Солнечная зарядка'],
  phobia: ['Высота', 'Замкнутые пространства', 'Пауки', 'Глубокая вода', 'Темнота', 'Громкие звуки', 'Змеи', 'Нет известных фобий'],
  fact: ['Умеет чинить почти любую бытовую вещь', 'Однажды прожил месяц без электричества', 'Знает несколько способов очистки воды', 'Быстро запоминает маршруты', 'Может поддержать разговор на пяти языках', 'Умеет выращивать еду в ограниченном пространстве', 'Спокойно действует в стрессовых ситуациях', 'Не умеет плавать']
};
const categoryLabels = {
  profession: 'Профессия', health: 'Здоровье', age: 'Возраст', hobby: 'Хобби',
  luggage: 'Багаж', phobia: 'Фобия', fact: 'Факт'
};

function pick(list) { return list[Math.floor(Math.random() * list.length)]; }
function makeCharacter() {
  return Object.fromEntries(Object.entries(characterPools).map(([key, values]) => [key, pick(values)]));
}
function makeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do { code = Array.from({ length: 5 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join(''); }
  while (rooms.has(code));
  return code;
}
function roomFor(socket) {
  return socket.data.roomCode ? rooms.get(socket.data.roomCode) : null;
}
function playerFor(room, socketId) {
  return room?.players.find(p => p.id === socketId);
}
function publicRoom(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    round: room.round,
    bunkerSlots: room.bunkerSlots,
    players: room.players.map(p => ({
      id: p.id, name: p.name, alive: p.alive, ready: p.ready,
      revealed: { ...p.revealed }, isHost: p.id === room.hostId,
      hasVoted: Boolean(room.votes[p.id])
    })),
    messages: room.messages,
    votesCount: Object.keys(room.votes).length,
    aliveCount: room.players.filter(p => p.alive).length,
    lastElimination: room.lastElimination,
    winners: room.winners,
    categoryLabels
  };
}
function emitRoom(room) { io.to(room.code).emit('room:update', publicRoom(room)); }
function sendPrivate(room, player) {
  io.to(player.id).emit('player:secret', player.character ? { character: player.character } : null);
}
function systemMessage(room, text) {
  room.messages.push({ id: `${Date.now()}-${Math.random()}`, system: true, text, time: Date.now() });
  if (room.messages.length > MAX_MESSAGES) room.messages.shift();
}
function isHost(room, socket) { return room && room.hostId === socket.id; }

io.on('connection', socket => {
  socket.on('room:create', ({ name } = {}, ack = () => {}) => {
    name = String(name || '').trim().slice(0, 20);
    if (!name) return ack({ ok: false, error: 'Введите имя.' });
    const code = makeCode();
    const room = {
      code, hostId: socket.id, phase: 'lobby', round: 1, bunkerSlots: 2,
      players: [], messages: [], votes: {}, lastElimination: null, winners: []
    };
    rooms.set(code, room);
    joinRoom(socket, room, name, ack);
  });

  socket.on('room:join', ({ code, name } = {}, ack = () => {}) => {
    code = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
    name = String(name || '').trim().slice(0, 20);
    const room = rooms.get(code);
    if (!name) return ack({ ok: false, error: 'Введите имя.' });
    if (!room) return ack({ ok: false, error: 'Комната не найдена. Проверьте код.' });
    if (room.players.length >= MAX_PLAYERS) return ack({ ok: false, error: `В комнате максимум ${MAX_PLAYERS} игроков.` });
    if (room.phase !== 'lobby') return ack({ ok: false, error: 'Игра уже началась.' });
    if (room.players.some(p => p.name.toLowerCase() === name.toLowerCase())) return ack({ ok: false, error: 'Это имя уже занято в комнате.' });
    joinRoom(socket, room, name, ack);
  });

  socket.on('chat:send', ({ text } = {}) => {
    const room = roomFor(socket);
    const player = playerFor(room, socket.id);
    const clean = String(text || '').trim().slice(0, 500);
    if (!room || !player || !clean) return;
    room.messages.push({ id: `${Date.now()}-${Math.random()}`, playerId: socket.id, name: player.name, text: clean, time: Date.now() });
    if (room.messages.length > MAX_MESSAGES) room.messages.shift();
    emitRoom(room);
  });

  socket.on('player:ready', ({ ready } = {}) => {
    const room = roomFor(socket); const player = playerFor(room, socket.id);
    if (!player || room.phase !== 'lobby') return;
    player.ready = Boolean(ready); emitRoom(room);
  });

  socket.on('game:start', ({ slots } = {}, ack = () => {}) => {
    const room = roomFor(socket);
    if (!isHost(room, socket)) return ack({ ok: false, error: 'Начать игру может только ведущий.' });
    if (room.players.length < 2) return ack({ ok: false, error: 'Нужно хотя бы 2 игрока.' });
    room.phase = 'reveal'; room.round = 1; room.votes = {}; room.lastElimination = null; room.winners = [];
    room.bunkerSlots = Math.max(1, Math.min(room.players.length - 1, Number(slots) || Math.ceil(room.players.length / 2)));
    room.players.forEach(p => { p.alive = true; p.character = makeCharacter(); p.revealed = {}; p.ready = false; sendPrivate(room, p); });
    systemMessage(room, 'Катастрофа произошла. Началось распределение мест в бункере.');
    emitRoom(room); ack({ ok: true });
  });

  socket.on('game:reveal', ({ category } = {}, ack = () => {}) => {
    const room = roomFor(socket); const player = playerFor(room, socket.id);
    if (!room || !player || !player.alive || room.phase !== 'reveal') return ack({ ok: false, error: 'Сейчас нельзя раскрыть характеристику.' });
    if (!Object.prototype.hasOwnProperty.call(player.character || {}, category)) return ack({ ok: false, error: 'Неизвестная характеристика.' });
    if (player.revealed[category]) return ack({ ok: false, error: 'Эта характеристика уже раскрыта.' });
    player.revealed[category] = player.character[category];
    systemMessage(room, `${player.name} раскрыл характеристику «${categoryLabels[category]}».`);
    emitRoom(room); ack({ ok: true });
  });

  socket.on('game:phase', ({ phase } = {}, ack = () => {}) => {
    const room = roomFor(socket);
    if (!isHost(room, socket)) return ack({ ok: false, error: 'Это действие доступно ведущему.' });
    const allowed = { reveal: 'discussion', discussion: 'vote' };
    if (allowed[room.phase] !== phase) return ack({ ok: false, error: 'Нельзя перейти на этот этап.' });
    room.phase = phase;
    if (phase === 'vote') { room.votes = {}; systemMessage(room, 'Голосование открыто. Выберите игрока, который покинет бункер.'); }
    else systemMessage(room, 'Началось общее обсуждение.');
    emitRoom(room); ack({ ok: true });
  });

  socket.on('game:vote', ({ targetId } = {}, ack = () => {}) => {
    const room = roomFor(socket); const voter = playerFor(room, socket.id); const target = playerFor(room, String(targetId || ''));
    if (!room || room.phase !== 'vote' || !voter?.alive) return ack({ ok: false, error: 'Сейчас голосование недоступно.' });
    if (!target || !target.alive || target.id === voter.id) return ack({ ok: false, error: 'Выберите другого игрока, который ещё в игре.' });
    room.votes[voter.id] = target.id;
    emitRoom(room); ack({ ok: true });
  });

  socket.on('game:resolve-vote', (_payload, ack = () => {}) => {
    const room = roomFor(socket);
    if (!isHost(room, socket) || room.phase !== 'vote') return ack({ ok: false, error: 'Сейчас нельзя завершить голосование.' });
    const alive = room.players.filter(p => p.alive);
    const counts = new Map();
    Object.values(room.votes).forEach(id => counts.set(id, (counts.get(id) || 0) + 1));
    const highest = Math.max(0, ...counts.values());
    const candidates = [...counts.entries()].filter(([, count]) => count === highest && highest > 0);
    let eliminated = null;
    if (candidates.length === 1) {
      eliminated = playerFor(room, candidates[0][0]);
      if (eliminated) eliminated.alive = false;
    }
    room.lastElimination = eliminated ? eliminated.name : 'Ничья — никто не покидает бункер';
    const survivors = room.players.filter(p => p.alive);
    if (survivors.length <= room.bunkerSlots) {
      room.phase = 'results'; room.winners = survivors.map(p => p.id);
      systemMessage(room, eliminated ? `${eliminated.name} покидает бункер. Места распределены!` : 'Голосование завершилось ничьей. Игра окончена.');
    } else {
      room.phase = 'discussion'; room.round += 1; room.votes = {};
      systemMessage(room, eliminated ? `${eliminated.name} покидает бункер. Раунд ${room.round}: обсуждение продолжается.` : `Ничья. Раунд ${room.round}: обсуждение продолжается.`);
    }
    emitRoom(room); ack({ ok: true });
  });

  socket.on('game:reset', (_payload, ack = () => {}) => {
    const room = roomFor(socket);
    if (!isHost(room, socket)) return ack({ ok: false, error: 'Сбросить игру может только ведущий.' });
    room.phase = 'lobby'; room.round = 1; room.votes = {}; room.lastElimination = null; room.winners = [];
    room.players.forEach(p => { p.alive = true; p.ready = false; p.character = null; p.revealed = {}; sendPrivate(room, p); });
    systemMessage(room, 'Ведущий вернул всех в лобби. Можно начать новую партию.');
    emitRoom(room); ack({ ok: true });
  });

  // WebRTC signalling is relayed only inside the sender's current room.
  for (const event of ['voice:offer', 'voice:answer', 'voice:ice']) {
    socket.on(event, ({ to, ...payload } = {}) => {
      const room = roomFor(socket);
      if (!room || !playerFor(room, socket.id) || !playerFor(room, String(to || ''))) return;
      io.to(String(to)).emit(event, { from: socket.id, ...payload });
    });
  }

  socket.on('disconnect', () => leaveRoom(socket));
});

function joinRoom(socket, room, name, ack) {
  const existing = room.players.map(p => p.id);
  const player = { id: socket.id, name, alive: true, ready: false, character: null, revealed: {} };
  room.players.push(player);
  socket.join(room.code); socket.data.roomCode = room.code;
  const peers = existing;
  ack({ ok: true, code: room.code, playerId: socket.id, peers, isHost: room.hostId === socket.id });
  io.to(socket.id).emit('room:update', publicRoom(room));
  peers.forEach(id => io.to(socket.id).emit('voice:peer-available', { id }));
  socket.to(room.code).emit('voice:peer-joined', { id: socket.id });
  systemMessage(room, `${name} присоединился к комнате.`);
  emitRoom(room);
}

function leaveRoom(socket) {
  const room = roomFor(socket);
  if (!room) return;
  const player = playerFor(room, socket.id);
  if (!player) return;
  room.players = room.players.filter(p => p.id !== socket.id);
  delete room.votes[socket.id];
  for (const [voter, target] of Object.entries(room.votes)) if (target === socket.id) delete room.votes[voter];
  if (!room.players.length) rooms.delete(room.code);
  else {
    if (room.hostId === socket.id) room.hostId = room.players[0].id;
    systemMessage(room, `${player.name} покинул комнату.`);
    emitRoom(room);
  }
  socket.to(room.code).emit('voice:peer-left', { id: socket.id });
  socket.data.roomCode = null;
}

const port = Number(process.env.PORT) || 3000;
server.listen(port, '0.0.0.0', () => {
  console.log(`Bunker Online запущен: http://localhost:${port}`);
});

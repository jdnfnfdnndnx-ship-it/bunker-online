
'use strict';

const $ = id => document.getElementById(id);

let socket;
let room = null;
let secret = null;
let isHost = false;
let myId = null;
let localStream = null;
const peers = new Map();

const categories = [
  'profession', 'health', 'age', 'hobby',
  'luggage', 'phobia', 'fact'
];

const labels = {
  profession: 'Профессия',
  health: 'Здоровье',
  age: 'Возраст',
  hobby: 'Хобби',
  luggage: 'Багаж',
  phobia: 'Фобия',
  fact: 'Факт'
};

function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s =>
    s.classList.toggle('active', s.id === id)
  );
}

function notify(message) {
  alert(message);
}

function connectSocket() {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/socket.io/socket.io.js';

    script.onload = () => {
      socket = io();

      socket.on('connect', () => {
        myId = socket.id;
        resolve();
      });

      socket.on('connect_error', reject);
      setupSocketEvents();
    };

    script.onerror = reject;
    document.head.appendChild(script);
  });
}

function setupSocketEvents() {
  socket.on('room:update', data => {
    room = data;
    renderRoom();
  });

  socket.on('player:secret', data => {
    secret = data?.character || null;
    renderCard();
  });

  socket.on('voice:peer-available', ({ id }) => {
    createPeer(id, true);
  });

  socket.on('voice:peer-joined', ({ id }) => {
    if (localStream) createPeer(id, true);
  });

  socket.on('voice:offer', async data => {
    const pc = await createPeer(data.from, false);
    await pc.setRemoteDescription(data.offer);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    socket.emit('voice:answer', {
      to: data.from,
      answer
    });
  });

  socket.on('voice:answer', async data => {
    const pc = peers.get(data.from);
    if (pc) await pc.setRemoteDescription(data.answer);
  });

  socket.on('voice:ice', async data => {
    const pc = peers.get(data.from);
    if (pc && data.candidate) {
      try {
        await pc.addIceCandidate(data.candidate);
      } catch (e) {
        console.warn(e);
      }
    }
  });

  socket.on('voice:peer-left', ({ id }) => {
    peers.get(id)?.close();
    peers.delete(id);
  });
}

async function createPeer(id, offerer) {
  if (peers.has(id)) return peers.get(id);

  const pc = new RTCPeerConnection({
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ]
  });

  peers.set(id, pc);

  if (localStream) {
    localStream.getTracks().forEach(track =>
      pc.addTrack(track, localStream)
    );
  }

  pc.ontrack = event => {
    let audio = document.getElementById('audio-' + id);

    if (!audio) {
      audio = document.createElement('audio');
      audio.id = 'audio-' + id;
      audio.autoplay = true;
      document.body.appendChild(audio);
    }

    audio.srcObject = event.streams[0];
    audio.play().catch(() => {});
  };

  pc.onicecandidate = event => {
    if (event.candidate) {
      socket.emit('voice:ice', {
        to: id,
        candidate: event.candidate
      });
    }
  };

  if (offerer) {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    socket.emit('voice:offer', {
      to: id,
      offer
    });
  }

  return pc;
}

function renderRoom() {
  if (!room) return;

  $('roomCodeDisplay').textContent = room.code;

  const players = room.players || [];

  $('playerCount').textContent =
    `Игроков: ${players.length} / 12`;

  $('playersList').innerHTML = players.map(p => `
    <div class="player">
      ${escapeHTML(p.name)}
      ${p.isHost ? ' ★ Ведущий' : ''}
    </div>
  `).join('');

  $('gamePlayers').innerHTML = players.map(p => `
    <div class="player">
      <strong>${escapeHTML(p.name)}</strong>
      <span>${p.alive ? 'В игре' : 'Выбыл'}</span>
      ${Object.entries(p.revealed || {}).map(([key, value]) =>
        `<div>${labels[key]}: ${escapeHTML(value)}</div>`
      ).join('')}
    </div>
  `).join('');

  $('messages').innerHTML = (room.messages || []).map(m => `
    <div class="message">
      <strong>${m.system ? 'СИСТЕМА' : escapeHTML(m.name)}</strong>
      <div>${escapeHTML(m.text)}</div>
    </div>
  `).join('');

  $('messages').scrollTop = $('messages').scrollHeight;

  $('startGame').style.display =
    room.phase === 'lobby' && room.hostId === myId ? '' : 'none';

  $('revealCard').style.display =
    room.phase === 'reveal' ? '' : 'none';

  $('voteButton').style.display =
    room.phase === 'results' || room.phase === 'lobby' ? 'none' : '';

  if (room.phase === 'reveal') {
    $('roundTitle').textContent = 'РАСКРЫТИЕ ХАРАКТЕРИСТИК';
  } else if (room.phase === 'discussion') {
    $('roundTitle').textContent = 'ОБСУЖДЕНИЕ';
  } else if (room.phase === 'vote') {
    $('roundTitle').textContent = 'ГОЛОСОВАНИЕ';
  } else if (room.phase === 'results') {
    $('roundTitle').textContent = 'ИТОГИ ИГРЫ';
  }

  $('timer').textContent =
    `РАУНД ${room.round || 1}`;

  renderVoting();

  if (room.phase === 'lobby') showScreen('lobby');
  else showScreen('game');
}

function renderCard() {
  if (!secret) {
    $('myCard').innerHTML = 'Карточка появится после начала игры.';
    return;
  }

  $('myCard').innerHTML = `
    <h3>ТВОЯ ЛИЧНАЯ КАРТОЧКА</h3>
    ${categories.map(key => `
      <div class="card-property">
        <strong>${labels[key]}</strong>
        <span>${escapeHTML(secret[key] || '')}</span>
      </div>
    `).join('')}
  `;
}

function renderVoting() {
  const area = $('votingArea');

  if (!room || room.phase !== 'vote') {
    area.innerHTML = '';
    return;
  }

  area.innerHTML = `
    <h3>КОГО ИСКЛЮЧИТЬ?</h3>
    ${room.players.filter(p => p.alive && p.id !== myId).map(p => `
      <button class="secondary vote-option"
        data-id="${p.id}">
        ${escapeHTML(p.name)}
      </button>
    `).join('')}
    <p>Проголосовало: ${room.votesCount}</p>
    ${room.hostId === myId ? `
      <button id="resolveVote" class="primary">
        ПОДВЕСТИ ИТОГИ
      </button>
    ` : ''}
  `;

  area.querySelectorAll('.vote-option').forEach(button => {
    button.onclick = () => {
      socket.emit('game:vote', {
        targetId: button.dataset.id
      }, result => {
        if (!result.ok) notify(result.error);
        else notify('Твой голос принят.');
      });
    };
  });

  const resolve = $('resolveVote');

  if (resolve) {
    resolve.onclick = () => {
      socket.emit('game:resolve-vote', {}, result => {
        if (!result.ok) notify(result.error);
      });
    };
  }
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  })[char]);
}

$('createRoom').onclick = () => {
  const name = $('playerName').value.trim();

  socket.emit('room:create', { name }, result => {
    if (!result.ok) notify(result.error);
    else {
      isHost = true;
      myId = result.playerId;
    }
  });
};

$('joinRoom').onclick = () => {
  const name = $('playerName').value.trim();
  const code = $('roomCode').value.trim();

  socket.emit('room:join', { name, code }, result => {
    if (!result.ok) notify(result.error);
    else {
      isHost = result.isHost;
      myId = result.playerId;
    }
  });
};

$('copyCode').onclick = async () => {
  if (!room) return;

  try {
    await navigator.clipboard.writeText(room.code);
    notify('Код комнаты скопирован!');
  } catch {
    notify('Код комнаты: ' + room.code);
  }
};

$('startGame').onclick = () => {
  socket.emit('game:start', {}, result => {
    if (!result.ok) notify(result.error);
  });
};

$('leaveRoom').onclick = () => location.reload();

$('revealCard').onclick = () => {
  if (!secret || !room) return;

  const player = room.players.find(p => p.id === myId);
  const available = categories.filter(key =>
    !player?.revealed?.[key]
  );

  if (!available.length) {
    notify('Все характеристики уже раскрыты.');
    return;
  }

  const category = available[0];

  socket.emit('game:reveal', { category }, result => {
    if (!result.ok) notify(result.error);
  });
};

$('voteButton').onclick = () => {
  if (!room || room.hostId !== myId) {
    notify('Переключить этап может только ведущий.');
    return;
  }

  const next = {
    reveal: 'discussion',
    discussion: 'vote'
  }[room.phase];

  if (next) {
    socket.emit('game:phase', { phase: next }, result => {
      if (!result.ok) notify(result.error);
    });
  }
};

$('sendMessage').onclick = sendMessage;

$('messageInput').addEventListener('keydown', event => {
  if (event.key === 'Enter') sendMessage();
});

function sendMessage() {
  const input = $('messageInput');
  const text = input.value.trim();

  if (!text || !room) return;

  socket.emit('chat:send', { text });
  input.value = '';
}

$('micButton').onclick = async () => {
  try {
    if (!localStream) {
      localStream = await navigator.mediaDevices.getUserMedia({
        audio: true
      });

      $('voiceStatus').textContent = 'Микрофон включён';

      for (const player of room?.players || []) {
        if (player.id !== myId) {
          const pc = await createPeer(player.id, true);
          localStream.getTracks().forEach(track => {
            if (!pc.getSenders().some(s => s.track === track)) {
              pc.addTrack(track, localStream);
            }
          });
        }
      }

      $('micButton').textContent = 'ВЫКЛЮЧИТЬ МИКРОФОН';
    } else {
      localStream.getTracks().forEach(track => track.stop());
      localStream = null;

      peers.forEach(pc => pc.close());
      peers.clear();

      document.querySelectorAll('audio[id^="audio-"]')
        .forEach(audio => audio.remove());

      $('voiceStatus').textContent = 'Микрофон выключен';
      $('micButton').textContent = 'ВКЛЮЧИТЬ МИКРОФОН';
    }
  } catch (error) {
    notify('Не удалось включить микрофон. Проверь разрешения браузера.');
  }
};

connectSocket().then(() => {
  const params = new URLSearchParams(location.search);
  const invitedCode = params.get('room');

  if (invitedCode) $('roomCode').value = invitedCode;
}).catch(() => {
  notify('Не удалось подключиться к серверу. Проверь публикацию сайта.');
});

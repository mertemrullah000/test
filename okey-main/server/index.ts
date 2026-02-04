import { createServer } from 'http';
import { randomBytes, randomInt } from 'crypto';
import { Server, Socket } from 'socket.io';
import {
  GameRoom,
  GameState,
  PlayerGameState,
  TurnInfo,
  GameResult,
  BotDifficulty,
  BOT,
} from '../src/game';
import { ITile, OkeyInfo } from '../src/game/Tile';
import { OpenedGroup } from '../src/game/Rules';
import prisma from '../src/lib/db';

// ============================================
// CONFIG
// ============================================

const PORT = process.env.SOCKET_PORT || 3001;
const CORS_ORIGIN = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

// ============================================
// TYPES
// ============================================

interface ConnectedUser {
  oderId: string;
  socketId: string;
  username: string;
  roomId: string | null;
}

interface CancelVote {
  proposerId: string;
  proposerName: string;
  votes: Record<string, 'yes' | 'no' | 'pending'>;
  startTime: number;
}

interface RoomInfo {
  id: string;
  code: string;
  name?: string;
  type: 'private' | 'public' | 'quick';
  ownerId: string;
  gameRoom: GameRoom;
  status: 'waiting' | 'playing' | 'finished';
  createdAt: number;
  cancelVote?: CancelVote;
}

// ============================================
// SERVER SETUP
// ============================================

const httpServer = createServer();
const io = new Server(httpServer, {
  cors: {
    origin: CORS_ORIGIN,
    methods: ['GET', 'POST'],
    credentials: true,
  },
  pingTimeout: 60000,
  pingInterval: 25000,
});

// ============================================
// DATA STORES
// ============================================

const users = new Map<string, ConnectedUser>();      // oderId -> user
const socketToUser = new Map<string, string>();       // socketId -> oderId
const rooms = new Map<string, RoomInfo>();            // roomId -> room
const quickMatchQueue: string[] = [];                 // socketIds waiting for match
const quickMatchTimeouts = new Map<string, NodeJS.Timeout>(); // socketId -> timeout (memory leak önleme)

// Reconnect sistemi
const RECONNECT_TIMEOUT = 30000; // 30 saniye
interface DisconnectedPlayer {
  oderId: string;
  username: string;
  roomId: string;
  timeout: NodeJS.Timeout;
  disconnectedAt: number;
}
const disconnectedPlayers = new Map<string, DisconnectedPlayer>(); // oderId -> info

// ============================================
// HELPERS
// ============================================

function generateId(): string {
  return randomBytes(16).toString('hex');
}

function generateRoomCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(randomInt(chars.length));
  }
  return code;
}

function getUserBySocket(socketId: string): ConnectedUser | undefined {
  const oderId = socketToUser.get(socketId);
  return oderId ? users.get(oderId) : undefined;
}

function getSocketById(socketId: string): Socket | undefined {
  return io.sockets.sockets.get(socketId);
}

function emitToUser(oderId: string, event: string, ...args: unknown[]): void {
  const user = users.get(oderId);
  if (user) {
    const socket = getSocketById(user.socketId);
    if (socket) {
      socket.emit(event, ...args);
    } else {
      console.log(`[emitToUser] Socket not found for user ${oderId}`);
    }
  } else {
    console.log(`[emitToUser] User not found: ${oderId}`);
  }
}

function emitToRoom(roomId: string, event: string, ...args: unknown[]): void {
  io.to(roomId).emit(event, ...args);
}

function broadcastOnlineCount(): void {
  io.emit('onlineCount', users.size);
}

// ============================================
// GAME ROOM CALLBACKS SETUP
// ============================================

function setupGameCallbacks(room: RoomInfo): void {
  const gameRoom = room.gameRoom;

  gameRoom.callbacks.onTurnChange = (turn: TurnInfo) => {
    const deckCount = gameRoom.getGameState().deckCount;
    emitToRoom(room.id, 'turnChanged', { ...turn, deckCount });
  };

  gameRoom.callbacks.onTileDrawn = (playerIndex: number, tile: ITile, fromDiscard: boolean, deckCount: number) => {
    const player = gameRoom.players[playerIndex];

    // Çeken oyuncuya taşı gönder (sadece gerçek oyuncu ise)
    if (!player.isBot) {
      emitToUser(player.id, 'tileDrawn', { tile, deckCount, fromDiscard });
    }

    // Tüm odaya deck güncellemesi gönder
    emitToRoom(room.id, 'deckUpdated', { deckCount });

    // Diğer oyunculara kim çektiğini bildir (taş içeriği hariç)
    for (const p of gameRoom.players) {
      if (p.id !== player.id && !p.isBot) {
        emitToUser(p.id, 'playerDrewTile', { playerIndex, fromDiscard, deckCount });
      }
    }

    // Taş çektikten sonra phase 'play' oldu, turnChanged event'i gönder
    const currentTurn = gameRoom.getGameState().currentTurn;
    emitToRoom(room.id, 'turnChanged', { ...currentTurn, deckCount });
  };

  gameRoom.callbacks.onTileDiscarded = (playerIndex: number, tile: ITile) => {
    const deckCount = gameRoom.getGameState().deckCount;
    emitToRoom(room.id, 'tileDiscarded', { playerIndex, tile, deckCount });
  };

  gameRoom.callbacks.onDiscardReturned = (playerIndex: number, returnedTile: ITile, newTile: ITile) => {
    const player = gameRoom.players[playerIndex];
    const deckCount = gameRoom.getGameState().deckCount;

    // Çöpe geri eklenen taşı tüm odaya bildir
    emitToRoom(room.id, 'discardReturned', { playerIndex, returnedTile, deckCount });

    // Yeni çekilen taşı sadece çeken oyuncuya gönder
    if (!player.isBot) {
      emitToUser(player.id, 'tileDrawn', { tile: newTile, deckCount, fromDiscard: false });
    }

    // Deck güncellemesi
    emitToRoom(room.id, 'deckUpdated', { deckCount });
  };

  gameRoom.callbacks.onGroupOpened = (group: OpenedGroup) => {
    emitToRoom(room.id, 'groupOpened', group);
  };

  gameRoom.callbacks.onGameEnd = async (result: GameResult) => {
    room.status = 'finished';
    emitToRoom(room.id, 'gameEnded', result);

    // Veritabanına kaydet
    try {
      // Sadece gerçek veritabanı kullanıcılarını filtrele
      // Botları (bot-), local/guest kullanıcıları (user_), ve Player_ ile başlayanları hariç tut
      const potentialRealPlayers = result.results.filter(p =>
        !p.oderId.startsWith('bot-') &&
        !p.oderId.startsWith('user_') &&
        !p.oderId.startsWith('Player_')
      );

      if (potentialRealPlayers.length === 0) return;

      // Veritabanında gerçekten var olan kullanıcıları kontrol et
      const existingUsers = await prisma.user.findMany({
        where: { id: { in: potentialRealPlayers.map(p => p.oderId) } },
        select: { id: true }
      });
      const existingUserIds = new Set(existingUsers.map((u: { id: string }) => u.id));

      const realPlayers = potentialRealPlayers.filter(p => existingUserIds.has(p.oderId));

      if (realPlayers.length === 0) return;

      // Oyun kaydı oluştur
      // winnerId'yi sadece gerçek veritabanı kullanıcısı ise kaydet
      const isValidWinnerId = result.winnerId &&
        !result.winnerId.startsWith('bot-') &&
        !result.winnerId.startsWith('user_');

      const game = await prisma.game.create({
        data: {
          status: 'finished',
          endedAt: new Date(),
          winnerId: isValidWinnerId ? result.winnerId : null,
        },
      });

      // Her oyuncu için sonuç kaydet ve istatistikleri güncelle
      for (const playerResult of realPlayers) {
        // GameResult kaydı oluştur
        await prisma.gameResult.create({
          data: {
            gameId: game.id,
            oderId: playerResult.oderId,
            position: playerResult.position,
            score: playerResult.finalScore,
            penalty: playerResult.penalty,
            coinsWon: playerResult.coinsWon,
            coinsLost: playerResult.coinsLost,
          },
        });

        // Kullanıcı coin ve istatistiklerini güncelle
        const isWinner = playerResult.oderId === result.winnerId;
        const coinChange = playerResult.coinsWon - playerResult.coinsLost;

        await prisma.user.update({
          where: { id: playerResult.oderId },
          data: {
            coins: { increment: coinChange },
            experience: { increment: isWinner ? 100 : 25 },
          },
        });

        // UserStatistics güncelle (yoksa oluştur)
        await prisma.userStatistics.upsert({
          where: { userId: playerResult.oderId },
          create: {
            userId: playerResult.oderId,
            gamesPlayed: 1,
            gamesWon: isWinner ? 1 : 0,
            gamesLost: isWinner ? 0 : 1,
            totalScore: playerResult.finalScore,
            highestScore: playerResult.finalScore,
            currentWinStreak: isWinner ? 1 : 0,
            longestWinStreak: isWinner ? 1 : 0,
          },
          update: {
            gamesPlayed: { increment: 1 },
            gamesWon: { increment: isWinner ? 1 : 0 },
            gamesLost: { increment: isWinner ? 0 : 1 },
            totalScore: { increment: playerResult.finalScore },
            highestScore: {
              set: playerResult.finalScore,
            },
            currentWinStreak: isWinner ? { increment: 1 } : { set: 0 },
            longestWinStreak: isWinner ? { increment: 1 } : undefined,
          },
        });
      }

      console.log(`[DB] Game ${game.id} saved with ${realPlayers.length} player results`);
    } catch (error) {
      console.error('[DB] Failed to save game result:', error);
    }
  };

  gameRoom.callbacks.onTurnTimeout = (playerIndex: number) => {
    emitToRoom(room.id, 'turnTimeout', playerIndex);
  };

  gameRoom.callbacks.onBotAction = (playerIndex: number, action: string, data?: unknown) => {
    // Bot aksiyonunu logla
    console.log(`[Bot ${playerIndex}] ${action}`, data || '');

    // Her bot aksiyonunda deck count'u broadcast et
    const deckCount = gameRoom.getGameState().deckCount;
    emitToRoom(room.id, 'deckUpdated', { deckCount });

    // Bot discard yaptıysa handCount da güncelle
    if (action === 'discard') {
      const state = gameRoom.getGameState();
      emitToRoom(room.id, 'playerHandUpdate', {
        playerIndex,
        handCount: state.players[playerIndex]?.handCount || 0,
        deckCount
      });
    }
  };
}

// ============================================
// QUICK MATCH
// ============================================

function tryQuickMatch(): void {
  if (quickMatchQueue.length < 4) return;

  // 4 oyuncu al
  const playerSocketIds = quickMatchQueue.splice(0, 4);
  const playerUsers = playerSocketIds
    .map(sid => getUserBySocket(sid))
    .filter((u): u is ConnectedUser => u !== undefined);

  if (playerUsers.length < 4) {
    // Yetersiz oyuncu, geri koy
    playerSocketIds.forEach(sid => {
      if (!quickMatchQueue.includes(sid)) {
        quickMatchQueue.push(sid);
      }
    });
    return;
  }

  // Oda oluştur
  const roomId = generateId();
  const roomCode = generateRoomCode();
  const gameRoom = new GameRoom(roomId, 'medium');

  // Oyuncuları ekle
  for (const user of playerUsers) {
    gameRoom.addPlayer(user.oderId, user.username, false);
    user.roomId = roomId;

    const socket = getSocketById(user.socketId);
    socket?.join(roomId);
  }

  const room: RoomInfo = {
    id: roomId,
    code: roomCode,
    type: 'quick',
    ownerId: playerUsers[0].oderId,
    gameRoom,
    status: 'playing',
    createdAt: Date.now(),
  };

  rooms.set(roomId, room);
  setupGameCallbacks(room);

  // Oyunu başlat
  gameRoom.startGame();

  // Her oyuncuya kendi state'ini gönder
  for (let i = 0; i < playerUsers.length; i++) {
    const state = gameRoom.getPlayerGameState(i);
    emitToUser(playerUsers[i].oderId, 'gameStarted', state);
  }

  console.log(`[Quick Match] Game started: ${roomCode}`);
}

// ============================================
// SOCKET HANDLERS
// ============================================

io.on('connection', (socket: Socket) => {
  console.log(`[Socket] Connected: ${socket.id}`);

  // Kullanıcı oluştur
  const oderId = `user_${generateId()}`;
  const user: ConnectedUser = {
    oderId,
    socketId: socket.id,
    username: `Player_${socket.id.slice(0, 6)}`,
    roomId: null,
  };

  users.set(oderId, user);
  socketToUser.set(socket.id, oderId);

  // Bağlantı onayı
  socket.emit('connected', { oderId, onlineCount: users.size });
  broadcastOnlineCount();

  // ==========================================
  // AUTH
  // ==========================================

  socket.on('setUsername', (data: { username: string; userId?: string } | string) => {
    // Eski format desteği (sadece string username)
    const username = typeof data === 'string' ? data : data.username;
    const userId = typeof data === 'object' ? data.userId : null;

    // Validasyon
    if (typeof username !== 'string') return;

    // Kullanıcı adını temizle ve doğrula
    const sanitizedUsername = username.trim().slice(0, 20);

    // Minimum 3 karakter, sadece harf, rakam ve alt çizgi
    if (sanitizedUsername.length < 3) {
      socket.emit('error', 'Kullanıcı adı en az 3 karakter olmalı');
      return;
    }

    if (!/^[a-zA-Z0-9_]+$/.test(sanitizedUsername)) {
      socket.emit('error', 'Kullanıcı adı sadece harf, rakam ve alt çizgi içerebilir');
      return;
    }

    user.username = sanitizedUsername;

    // Eğer userId varsa ve geçerli bir cuid formatındaysa, oderId'yi güncelle
    if (userId && typeof userId === 'string' && userId.length > 10) {
      // Eski oderId ile kayıtları temizle
      const oldUserId = user.oderId;
      users.delete(oldUserId);

      // Yeni userId ile güncelle
      user.oderId = userId;
      users.set(userId, user);
      socketToUser.set(socket.id, userId);

      // Eğer kullanıcı bir odadaysa, odadaki oyuncunun ID'sini de güncelle
      if (user.roomId) {
        const room = rooms.get(user.roomId);
        if (room?.gameRoom) {
          const player = room.gameRoom.players.find(p => p.id === oldUserId);
          if (player) {
            player.id = userId;
          }
        }
      }

      console.log(`[Auth] User ${sanitizedUsername} authenticated with ID: ${userId}`);
    }

    // Eğer kullanıcı bir odadaysa, odadaki oyuncunun username'ini de güncelle
    if (user.roomId) {
      const room = rooms.get(user.roomId);
      if (room?.gameRoom) {
        const player = room.gameRoom.players.find(p => p.id === user.oderId);
        if (player) {
          player.username = sanitizedUsername;
          console.log(`[Auth] Updated player username in room: ${sanitizedUsername}`);
        }
      }
    }
  });

  // ==========================================
  // QUICK MATCH
  // ==========================================

  socket.on('quickMatch', (options?: { botDifficulty?: string }) => {
    const difficulty = (options?.botDifficulty || 'medium') as BotDifficulty;

    // Zaten kuyrukta mı?
    if (quickMatchQueue.includes(socket.id)) {
      socket.emit('error', 'Zaten kuyruktesiniz');
      return;
    }

    quickMatchQueue.push(socket.id);
    console.log(`[Quick Match] ${user.username} kuyruğa eklendi. Kuyruk: ${quickMatchQueue.length}`);

    // 4 oyuncu varsa hemen başlat
    if (quickMatchQueue.length >= 4) {
      tryQuickMatch();
      return;
    }

    // Kuyruk durumunu bildir
    socket.emit('matchmakingStatus', { playersInQueue: quickMatchQueue.length, waitTime: 30 });

    // 30 saniye sonra botlarla tamamla
    const timeout = setTimeout(() => {
      // Timeout'u temizle
      quickMatchTimeouts.delete(socket.id);

      // Hala kuyrukta mı?
      const idx = quickMatchQueue.indexOf(socket.id);
      if (idx === -1) return;

      // Kuyruktan çıkar
      quickMatchQueue.splice(idx, 1);

      // Oda oluştur
      const roomId = generateId();
      const roomCode = generateRoomCode();
      const gameRoom = new GameRoom(roomId, difficulty);

      // Oyuncuyu ekle
      gameRoom.addPlayer(user.oderId, user.username, false);
      user.roomId = roomId;
      socket.join(roomId);

      // Botlarla doldur
      gameRoom.fillWithBots();

      const room: RoomInfo = {
        id: roomId,
        code: roomCode,
        type: 'quick',
        ownerId: user.oderId,
        gameRoom,
        status: 'playing',
        createdAt: Date.now(),
      };

      rooms.set(roomId, room);
      setupGameCallbacks(room);

      // Oyunu başlat
      gameRoom.startGame();

      // State gönder
      const playerIndex = gameRoom.players.findIndex(p => p.id === user.oderId);
      const state = gameRoom.getPlayerGameState(playerIndex);
      socket.emit('gameStarted', state);

      console.log(`[Quick Match] 30sn sonra botlarla başladı: ${roomCode}`);
    }, 30000);

    // Timeout'u kaydet (memory leak önleme)
    quickMatchTimeouts.set(socket.id, timeout);
  });

  socket.on('cancelQuickMatch', () => {
    const idx = quickMatchQueue.indexOf(socket.id);
    if (idx !== -1) {
      quickMatchQueue.splice(idx, 1);

      // Timeout'u temizle (memory leak önleme)
      const timeout = quickMatchTimeouts.get(socket.id);
      if (timeout) {
        clearTimeout(timeout);
        quickMatchTimeouts.delete(socket.id);
      }

      socket.emit('matchCancelled');
    }
  });

  // ==========================================
  // ROOM MANAGEMENT
  // ==========================================

  socket.on('createRoom', (options: { type: string; name?: string; botDifficulty?: string }) => {
    const difficulty = (options.botDifficulty || 'medium') as BotDifficulty;
    const roomId = generateId();
    const roomCode = generateRoomCode();
    const gameRoom = new GameRoom(roomId, difficulty);

    gameRoom.addPlayer(user.oderId, user.username, false);
    user.roomId = roomId;
    socket.join(roomId);

    const room: RoomInfo = {
      id: roomId,
      code: roomCode,
      name: options.name,
      type: options.type === 'PUBLIC' ? 'public' : 'private',
      ownerId: user.oderId,
      gameRoom,
      status: 'waiting',
      createdAt: Date.now(),
    };

    rooms.set(roomId, room);

    socket.emit('roomCreated', {
      id: roomId,
      code: roomCode,
      name: options.name,
      type: room.type,
      status: 'waiting',
      members: gameRoom.players.map(p => ({
        id: p.id,
        username: p.username,
        isOwner: p.id === user.oderId,
        isReady: false,
        isBot: p.isBot,
        seatIndex: p.seatIndex,
      })),
      maxPlayers: 4,
      botDifficulty: difficulty,
    });

    console.log(`[Room] Created: ${roomCode} by ${user.username}`);
  });

  socket.on('joinRoom', (code: string) => {
    const room = Array.from(rooms.values()).find(r => r.code === code.toUpperCase());

    if (!room) {
      socket.emit('error', 'Oda bulunamadı');
      return;
    }

    if (room.status !== 'waiting') {
      socket.emit('error', 'Oyun başlamış');
      return;
    }

    if (room.gameRoom.players.length >= 4) {
      socket.emit('error', 'Oda dolu');
      return;
    }

    room.gameRoom.addPlayer(user.oderId, user.username, false);
    user.roomId = room.id;
    socket.join(room.id);

    // Yeni üye bilgisi
    const member = {
      id: user.oderId,
      username: user.username,
      isOwner: false,
      isReady: false,
      isBot: false,
      seatIndex: room.gameRoom.players.length - 1,
    };

    socket.emit('roomJoined', {
      id: room.id,
      code: room.code,
      name: room.name,
      type: room.type,
      status: room.status,
      members: room.gameRoom.players.map(p => ({
        id: p.id,
        username: p.username,
        isOwner: p.id === room.ownerId,
        isReady: false,
        isBot: p.isBot,
        seatIndex: p.seatIndex,
      })),
      maxPlayers: 4,
    });

    socket.to(room.id).emit('playerJoined', member);

    console.log(`[Room] ${user.username} joined ${room.code}`);
  });

  socket.on('leaveRoom', () => {
    if (!user.roomId) return;

    const room = rooms.get(user.roomId);
    if (!room) return;

    socket.leave(room.id);
    room.gameRoom.removePlayer(user.oderId);

    socket.to(room.id).emit('playerLeft', user.oderId);

    // Oda boşsa sil
    const realPlayers = room.gameRoom.players.filter(p => !p.isBot);
    if (realPlayers.length === 0) {
      room.gameRoom.destroy();
      rooms.delete(room.id);
    }

    user.roomId = null;
    socket.emit('roomLeft');
  });

  socket.on('startGame', () => {
    if (!user.roomId) return;

    const room = rooms.get(user.roomId);
    if (!room) return;

    if (room.ownerId !== user.oderId) {
      socket.emit('error', 'Sadece oda sahibi başlatabilir');
      return;
    }

    // Botlarla doldur
    room.gameRoom.fillWithBots();
    setupGameCallbacks(room);

    // Geri sayım
    emitToRoom(room.id, 'gameStarting', 3);

    setTimeout(() => {
      room.gameRoom.startGame();
      room.status = 'playing';

      // Her oyuncuya state gönder
      for (let i = 0; i < room.gameRoom.players.length; i++) {
        const player = room.gameRoom.players[i];
        if (!player.isBot) {
          const state = room.gameRoom.getPlayerGameState(i);
          emitToUser(player.id, 'gameStarted', state);
        }
      }

      console.log(`[Room] Game started: ${room.code}`);
    }, 3000);
  });

  // ==========================================
  // GAME ACTIONS
  // ==========================================

  socket.on('drawFromDeck', () => {
    if (!user.roomId) return;
    const room = rooms.get(user.roomId);
    if (!room) return;

    const playerIndex = room.gameRoom.players.findIndex(p => p.id === user.oderId);
    if (playerIndex === -1) return;

    const result = room.gameRoom.drawFromDeck(playerIndex);
    if (!result.success) {
      socket.emit('error', result.error);
    }
  });

  socket.on('drawFromDiscard', () => {
    if (!user.roomId) return;
    const room = rooms.get(user.roomId);
    if (!room) return;

    const playerIndex = room.gameRoom.players.findIndex(p => p.id === user.oderId);
    if (playerIndex === -1) return;

    const result = room.gameRoom.drawFromDiscard(playerIndex);
    if (!result.success) {
      socket.emit('error', result.error);
    }
  });

  socket.on('discardTile', (tileId: string) => {
    if (!user.roomId) return;
    const room = rooms.get(user.roomId);
    if (!room) return;

    const playerIndex = room.gameRoom.players.findIndex(p => p.id === user.oderId);
    if (playerIndex === -1) return;

    const result = room.gameRoom.discardTile(playerIndex, tileId);
    if (!result.success) {
      socket.emit('error', result.error);
    }
  });

  // Çöpten çekilen taşı geri koy ve desteden çek
  socket.on('returnDiscardAndDrawDeck', () => {
    if (!user.roomId) return;
    const room = rooms.get(user.roomId);
    if (!room) return;

    const playerIndex = room.gameRoom.players.findIndex(p => p.id === user.oderId);
    if (playerIndex === -1) return;

    const result = room.gameRoom.returnDiscardAndDrawDeck(playerIndex);
    if (!result.success) {
      socket.emit('error', result.error);
    }
  });

  socket.on('openSet', (tileIds: string[]) => {
    if (!user.roomId) return;
    const room = rooms.get(user.roomId);
    if (!room) return;

    const playerIndex = room.gameRoom.players.findIndex(p => p.id === user.oderId);
    if (playerIndex === -1) return;

    const result = room.gameRoom.openSet(playerIndex, tileIds);
    if (!result.success) {
      socket.emit('error', result.error);
    }
  });

  socket.on('openSeries', (tileIds: string[]) => {
    if (!user.roomId) return;
    const room = rooms.get(user.roomId);
    if (!room) return;

    const playerIndex = room.gameRoom.players.findIndex(p => p.id === user.oderId);
    if (playerIndex === -1) return;

    const result = room.gameRoom.openSeries(playerIndex, tileIds);
    if (!result.success) {
      socket.emit('error', result.error);
    }
  });

  socket.on('openPairs', (tileIds: string[]) => {
    if (!user.roomId) return;
    const room = rooms.get(user.roomId);
    if (!room) return;

    const playerIndex = room.gameRoom.players.findIndex(p => p.id === user.oderId);
    if (playerIndex === -1) return;

    const result = room.gameRoom.openPairs(playerIndex, tileIds);
    if (!result.success) {
      socket.emit('error', result.error);
    }
  });

  // Birden fazla grup açma (ilk açılış için)
  socket.on('openMultipleGroups', (groups: string[][]) => {
    if (!user.roomId) return;
    const room = rooms.get(user.roomId);
    if (!room) return;

    const playerIndex = room.gameRoom.players.findIndex(p => p.id === user.oderId);
    if (playerIndex === -1) return;

    const result = room.gameRoom.openMultipleGroups(playerIndex, groups);
    if (!result.success) {
      socket.emit('error', result.error);
    }
  });

  socket.on('sortHand', (sortType: 'color' | 'number') => {
    if (!user.roomId) return;
    const room = rooms.get(user.roomId);
    if (!room) return;

    const playerIndex = room.gameRoom.players.findIndex(p => p.id === user.oderId);
    if (playerIndex === -1) return;

    const sortedHand = room.gameRoom.sortHand(playerIndex, sortType);
    socket.emit('handSorted', sortedHand.map(t => t.serialize()));
  });

  // ==========================================
  // CANCEL GAME (OYUNU BOZ)
  // ==========================================

  socket.on('proposeCancelGame', () => {
    if (!user.roomId) return;

    const room = rooms.get(user.roomId);
    if (!room || room.status !== 'playing') {
      socket.emit('error', 'Oyun aktif değil');
      return;
    }

    // Zaten bir oylama var mı?
    if (room.cancelVote) {
      socket.emit('error', 'Zaten bir oylama devam ediyor');
      return;
    }

    const playerIndex = room.gameRoom.players.findIndex(p => p.id === user.oderId);
    if (playerIndex === -1) return;

    // Gerçek oyuncu sayısını hesapla
    const realPlayers = room.gameRoom.players.filter(p => !p.isBot);

    // Tek gerçek oyuncu varsa direkt yeniden başlat
    if (realPlayers.length <= 1) {
      console.log(`[Cancel Game] Tek oyuncu, direkt restart: ${room.code}`);
      emitToRoom(room.id, 'cancelVoteResult', { accepted: true });

      // Oyunu yeniden başlat
      room.gameRoom.restart();
      room.status = 'playing';

      // Her oyuncuya yeni state gönder
      for (let i = 0; i < room.gameRoom.players.length; i++) {
        const player = room.gameRoom.players[i];
        if (!player.isBot) {
          const state = room.gameRoom.getPlayerGameState(i);
          emitToUser(player.id, 'gameStarted', state);
        }
      }

      emitToRoom(room.id, 'gameRestarted', { message: 'Oyun yeniden başladı!' });
      return;
    }

    // Oylama başlat
    const votes: Record<string, 'yes' | 'no' | 'pending'> = {};

    // Tüm gerçek oyuncuları ekle
    for (const player of realPlayers) {
      votes[player.id] = player.id === user.oderId ? 'yes' : 'pending';
    }

    room.cancelVote = {
      proposerId: user.oderId,
      proposerName: user.username,
      votes,
      startTime: Date.now(),
    };

    console.log(`[Cancel Game] Oylama başlatıldı: ${room.code} by ${user.username}`);

    // Tüm gerçek oyunculara bildir
    emitToRoom(room.id, 'cancelVoteStarted', {
      proposer: user.username,
      votes: room.cancelVote.votes,
    });
  });

  socket.on('voteCancelGame', (data: { vote: 'yes' | 'no' }) => {
    if (!user.roomId) return;

    const room = rooms.get(user.roomId);
    if (!room || !room.cancelVote) {
      socket.emit('error', 'Aktif bir oylama yok');
      return;
    }

    // Oy verme hakkı var mı?
    if (room.cancelVote.votes[user.oderId] === undefined) {
      socket.emit('error', 'Bu oylamaya katılamazsınız');
      return;
    }

    // Zaten oy verdiyse
    if (room.cancelVote.votes[user.oderId] !== 'pending') {
      socket.emit('error', 'Zaten oy verdiniz');
      return;
    }

    // Oyu kaydet
    room.cancelVote.votes[user.oderId] = data.vote;

    console.log(`[Cancel Game] Oy: ${user.username} -> ${data.vote}`);

    // Tüm oylar verildi mi kontrol et
    const realPlayers = room.gameRoom.players.filter(p => !p.isBot);
    const allVoted = realPlayers.every(p => room.cancelVote!.votes[p.id] !== 'pending');

    if (allVoted) {
      // Tüm oylar "yes" mi?
      const allYes = realPlayers.every(p => room.cancelVote!.votes[p.id] === 'yes');

      if (allYes) {
        console.log(`[Cancel Game] Kabul edildi: ${room.code}`);
        emitToRoom(room.id, 'cancelVoteResult', { accepted: true });

        // Oylamayı temizle
        delete room.cancelVote;

        // Oyunu yeniden başlat
        room.gameRoom.restart();
        room.status = 'playing';

        // Her oyuncuya yeni state gönder
        for (let i = 0; i < room.gameRoom.players.length; i++) {
          const player = room.gameRoom.players[i];
          if (!player.isBot) {
            const state = room.gameRoom.getPlayerGameState(i);
            emitToUser(player.id, 'gameStarted', state);
          }
        }

        emitToRoom(room.id, 'gameRestarted', { message: 'Oyun yeniden başladı!' });
      } else {
        console.log(`[Cancel Game] Reddedildi: ${room.code}`);
        emitToRoom(room.id, 'cancelVoteResult', { accepted: false });
        delete room.cancelVote;
      }
    } else {
      // Oylama durumunu güncelle
      emitToRoom(room.id, 'cancelVoteUpdate', {
        votes: room.cancelVote.votes,
      });
    }
  });

  // ==========================================
  // CHAT
  // ==========================================

  socket.on('sendMessage', (content: string) => {
    if (!user.roomId) return;

    // Mesaj validasyonu
    if (typeof content !== 'string') return;

    // Mesajı temizle ve sınırla
    let sanitizedContent = content
      .trim()
      .slice(0, 500) // Maksimum 500 karakter
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;');

    // Boş mesaj gönderme
    if (!sanitizedContent) return;

    emitToRoom(user.roomId, 'messageReceived', {
      senderId: user.oderId,
      senderName: user.username,
      content: sanitizedContent,
      timestamp: Date.now(),
    });
  });

  // ==========================================
  // DISCONNECT
  // ==========================================

  socket.on('disconnect', () => {
    console.log(`[Socket] Disconnected: ${socket.id}`);

    // Quick match timeout'u temizle (memory leak önleme)
    const timeout = quickMatchTimeouts.get(socket.id);
    if (timeout) {
      clearTimeout(timeout);
      quickMatchTimeouts.delete(socket.id);
    }

    // Kuyruktan çıkar
    const queueIdx = quickMatchQueue.indexOf(socket.id);
    if (queueIdx !== -1) {
      quickMatchQueue.splice(queueIdx, 1);
    }

    // Odadaysa ve oyun devam ediyorsa reconnect şansı ver
    if (user.roomId) {
      const room = rooms.get(user.roomId);
      if (room && room.status === 'playing') {
        // Reconnect için timeout başlat
        const reconnectTimeout = setTimeout(() => {
          // Timeout doldu, oyuncuyu bota dönüştür
          const disconnected = disconnectedPlayers.get(user.oderId);
          if (disconnected) {
            const r = rooms.get(disconnected.roomId);
            if (r) {
              r.gameRoom.removePlayer(disconnected.oderId);
              emitToRoom(r.id, 'playerLeft', disconnected.oderId);
              emitToRoom(r.id, 'systemMessage', `${disconnected.username} oyundan ayrıldı (bağlantı zaman aşımı)`);

              const realPlayers = r.gameRoom.players.filter(p => !p.isBot);
              if (realPlayers.length === 0) {
                r.gameRoom.destroy();
                rooms.delete(r.id);
              }
            }
            disconnectedPlayers.delete(user.oderId);
          }
        }, RECONNECT_TIMEOUT);

        disconnectedPlayers.set(user.oderId, {
          oderId: user.oderId,
          username: user.username,
          roomId: user.roomId,
          timeout: reconnectTimeout,
          disconnectedAt: Date.now(),
        });

        // Diğer oyunculara bildir
        socket.to(room.id).emit('playerDisconnected', {
          oderId: user.oderId,
          username: user.username,
          reconnectTimeout: RECONNECT_TIMEOUT,
        });

        console.log(`[Reconnect] ${user.username} has ${RECONNECT_TIMEOUT / 1000}s to reconnect`);
      } else {
        // Oyun devam etmiyorsa normal çıkış
        if (room) {
          room.gameRoom.removePlayer(user.oderId);
          socket.to(room.id).emit('playerLeft', user.oderId);

          const realPlayers = room.gameRoom.players.filter(p => !p.isBot);
          if (realPlayers.length === 0) {
            room.gameRoom.destroy();
            rooms.delete(room.id);
          }
        }
      }
    }

    // Kullanıcıyı sil
    users.delete(user.oderId);
    socketToUser.delete(socket.id);
    broadcastOnlineCount();
  });

  // ==========================================
  // RECONNECT
  // ==========================================

  socket.on('reconnect', (oderId: string) => {
    const disconnected = disconnectedPlayers.get(oderId);
    if (!disconnected) {
      socket.emit('reconnectFailed', 'Oturum bulunamadı veya süre doldu');
      return;
    }

    // Timeout'u iptal et
    clearTimeout(disconnected.timeout);
    disconnectedPlayers.delete(oderId);

    const room = rooms.get(disconnected.roomId);
    if (!room) {
      socket.emit('reconnectFailed', 'Oda artık mevcut değil');
      return;
    }

    // Kullanıcıyı geri ekle
    user.oderId = disconnected.oderId;
    user.username = disconnected.username;
    user.roomId = disconnected.roomId;

    users.set(user.oderId, user);
    socketToUser.set(socket.id, user.oderId);

    // Oyuncuyu odaya geri bağla
    socket.join(room.id);
    room.gameRoom.reconnectPlayer(user.oderId, socket.id);

    // Mevcut oyun durumunu gönder
    const gameState = room.gameRoom.getPlayerGameState(
      room.gameRoom.players.findIndex(p => p.id === user.oderId)
    );

    socket.emit('reconnectSuccess', {
      roomId: room.id,
      gameState,
    });

    // Diğer oyunculara bildir
    socket.to(room.id).emit('playerReconnected', {
      oderId: user.oderId,
      username: user.username,
    });

    console.log(`[Reconnect] ${user.username} reconnected successfully`);
  });
});

// ============================================
// PERIODIC CLEANUP
// ============================================

setInterval(() => {
  const now = Date.now();
  const staleThreshold = 30 * 60 * 1000; // 30 dakika

  for (const [roomId, room] of rooms.entries()) {
    if (room.status === 'waiting' && now - room.createdAt > staleThreshold) {
      console.log(`[Cleanup] Removing stale room: ${room.code}`);
      room.gameRoom.destroy();
      rooms.delete(roomId);
    }
  }
}, 5 * 60 * 1000);

// ============================================
// START
// ============================================

httpServer.listen(PORT, () => {
  console.log(`🎮 Socket.IO server running on port ${PORT}`);
  console.log(`   CORS origin: ${CORS_ORIGIN}`);
});

export { io, httpServer };

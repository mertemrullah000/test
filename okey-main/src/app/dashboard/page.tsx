'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { signOut, useSession } from 'next-auth/react';
import { toast } from 'sonner';
import { getSocket, connectSocket, socketEmit } from '@/lib/socket';
import { useGameStore } from '@/store/gameStore';

type BotDifficulty = 'easy' | 'medium' | 'hard';

export default function DashboardPage() {
  const router = useRouter();
  const { data: session, status } = useSession();
  const [onlineCount, setOnlineCount] = useState(0);
  const [isMatchmaking, setIsMatchmaking] = useState(false);
  const [matchTimer, setMatchTimer] = useState(0);
  const [roomCode, setRoomCode] = useState('');
  const [botDifficulty, setBotDifficulty] = useState<BotDifficulty>('medium');
  const [showSettings, setShowSettings] = useState(false);

  const { setGameState, setRoom, setIsRoomOwner } = useGameStore();

  useEffect(() => {
    if (status === 'unauthenticated') {
      router.push('/login');
    }
  }, [status, router]);

  // Matchmaking timer (max 30 saniye)
  useEffect(() => {
    let interval: NodeJS.Timeout;
    if (isMatchmaking) {
      interval = setInterval(() => {
        setMatchTimer(t => {
          if (t >= 30) return 30;
          return t + 1;
        });
      }, 1000);
    } else {
      setMatchTimer(0);
    }
    return () => clearInterval(interval);
  }, [isMatchmaking]);

  useEffect(() => {
    const socket = getSocket();

    socket.on('connected', ({ onlineCount }) => {
      setOnlineCount(onlineCount);
      if (session?.user?.name) {
        socketEmit.setUsername(session.user.name);
      }
    });

    socket.on('onlineCount', setOnlineCount);

    socket.on('gameStarted', (state) => {
      setGameState(state);
      setIsMatchmaking(false);
      router.push('/game');
    });

    socket.on('roomCreated', (room) => {
      setRoom(room);
      setIsRoomOwner(true);
      router.push('/room');
    });

    socket.on('roomJoined', (room) => {
      setRoom(room);
      setIsRoomOwner(false);
      router.push('/room');
    });

    socket.on('matchmakingStatus', ({ playersInQueue }) => {
      toast.info(`Kuyrukta ${playersInQueue} oyuncu`);
    });

    socket.on('error', (msg) => toast.error(msg));

    connectSocket();

    return () => {
      socket.off('connected');
      socket.off('onlineCount');
      socket.off('gameStarted');
      socket.off('roomCreated');
      socket.off('roomJoined');
      socket.off('matchmakingStatus');
      socket.off('error');
    };
  }, [session, router, setGameState, setRoom, setIsRoomOwner]);

  const handleQuickMatch = useCallback(() => {
    setIsMatchmaking(true);
    setMatchTimer(0);
    socketEmit.quickMatch(botDifficulty);
    toast.info('Oyuncu aranıyor... (30 saniye)');
  }, [botDifficulty]);

  const handleCancelMatch = useCallback(() => {
    setIsMatchmaking(false);
    socketEmit.cancelQuickMatch();
    toast.info('Eşleşme iptal edildi');
  }, []);

  const handleCreateRoom = useCallback(() => {
    socketEmit.createRoom({ type: 'PRIVATE', botDifficulty });
    toast.info('Oda oluşturuluyor...');
  }, [botDifficulty]);

  const handleJoinRoom = useCallback(() => {
    if (roomCode.length !== 6) {
      toast.error('Oda kodu 6 karakter olmalı');
      return;
    }
    socketEmit.joinRoom(roomCode.toUpperCase());
  }, [roomCode]);

  if (status === 'loading') {
    return (
      <div className="auth-bg flex items-center justify-center min-h-screen">
        <div className="text-white text-xl">Yükleniyor...</div>
      </div>
    );
  }

  const difficultyLabels: Record<BotDifficulty, string> = {
    easy: 'Kolay',
    medium: 'Orta',
    hard: 'Zor',
  };

  return (
    <div className="auth-bg min-h-screen p-4">
      <div className="max-w-4xl mx-auto">
        {/* Header */}
        <header className="flex items-center justify-between mb-8">
          <h1 className="text-3xl font-bold text-white">101 Okey</h1>
          <div className="flex items-center gap-4">
            <span className="text-white/80">{onlineCount} online</span>
            <span className="text-white">{session?.user?.name}</span>
            <button
              onClick={() => setShowSettings(!showSettings)}
              className="text-white/60 hover:text-white"
            >
              Ayarlar
            </button>
            <button
              onClick={() => signOut({ callbackUrl: '/' })}
              className="text-white/60 hover:text-white"
            >
              Çıkış
            </button>
          </div>
        </header>

        {/* Settings Panel */}
        {showSettings && (
          <div className="bg-white/10 backdrop-blur-sm rounded-xl p-6 mb-6">
            <h2 className="text-xl font-semibold text-white mb-4">Ayarlar</h2>
            <div className="space-y-4">
              <div>
                <label className="block text-white/70 mb-2">Bot Zorluğu</label>
                <div className="flex gap-2">
                  {(['easy', 'medium', 'hard'] as BotDifficulty[]).map((diff) => (
                    <button
                      key={diff}
                      onClick={() => setBotDifficulty(diff)}
                      className={`px-4 py-2 rounded-lg transition-colors ${
                        botDifficulty === diff
                          ? 'bg-amber-500 text-white'
                          : 'bg-white/10 text-white/70 hover:bg-white/20'
                      }`}
                    >
                      {difficultyLabels[diff]}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Bot difficulty indicator */}
        <div className="text-center mb-4">
          <span className="text-white/60 text-sm">
            Bot Zorluğu: <span className="text-amber-400">{difficultyLabels[botDifficulty]}</span>
          </span>
        </div>

        {/* Game Modes */}
        <div className="grid md:grid-cols-2 gap-6">
          {/* Quick Match */}
          <div className="bg-white/10 backdrop-blur-sm rounded-xl p-6">
            <h2 className="text-xl font-semibold text-white mb-4">Hızlı Oyun</h2>
            <p className="text-white/70 mb-4">
              30 saniye oyuncu beklenir, gelmezse botlarla başlar.
            </p>
            {isMatchmaking ? (
              <div>
                <div className="text-center text-white mb-4">
                  <div className="text-3xl font-bold">{Math.max(0, 30 - matchTimer)}s</div>
                  <div className="text-white/60">Oyuncu aranıyor...</div>
                </div>
                <button onClick={handleCancelMatch} className="w-full btn-secondary">
                  İptal Et
                </button>
              </div>
            ) : (
              <button onClick={handleQuickMatch} className="w-full btn-primary">
                Oyna
              </button>
            )}
          </div>

          {/* Private Room */}
          <div className="bg-white/10 backdrop-blur-sm rounded-xl p-6">
            <h2 className="text-xl font-semibold text-white mb-4">Özel Oda</h2>
            <p className="text-white/70 mb-4">Arkadaşlarınla oynamak için oda oluştur.</p>
            <button onClick={handleCreateRoom} className="w-full btn-primary mb-4">
              Oda Oluştur
            </button>
            <div className="flex gap-2">
              <input
                type="text"
                value={roomCode}
                onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                placeholder="Oda Kodu"
                maxLength={6}
                className="flex-1 px-4 py-2 rounded-lg bg-white/10 text-white placeholder-white/50 border border-white/20"
              />
              <button onClick={handleJoinRoom} className="btn-secondary">
                Katıl
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

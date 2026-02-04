'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { toast } from 'sonner';
import { getSocket, socketEmit } from '@/lib/socket';
import { useGameStore } from '@/store/gameStore';
import { RoomMember } from '@/types/game';

export default function RoomPage() {
  const router = useRouter();
  const { data: session } = useSession();
  const { room, setRoom, setGameState, resetRoom, isRoomOwner } = useGameStore();
  const [countdown, setCountdown] = useState<number | null>(null);

  useEffect(() => {
    if (!room) {
      router.push('/dashboard');
      return;
    }

    const socket = getSocket();

    socket.on('playerJoined', (member: RoomMember) => {
      if (room) {
        setRoom({ ...room, members: [...room.members, member] });
      }
      toast.info(`${member.username} odaya katıldı`);
    });

    socket.on('playerLeft', (playerId: string) => {
      if (room) {
        const leftMember = room.members.find(m => m.id === playerId);
        setRoom({ ...room, members: room.members.filter(m => m.id !== playerId) });
        if (leftMember) {
          toast.info(`${leftMember.username} odadan ayrıldı`);
        }
      }
    });

    socket.on('gameStarting', (seconds: number) => {
      setCountdown(seconds);
      const interval = setInterval(() => {
        setCountdown(prev => {
          if (prev === null || prev <= 1) {
            clearInterval(interval);
            return null;
          }
          return prev - 1;
        });
      }, 1000);
    });

    socket.on('gameStarted', (state) => {
      setGameState(state);
      router.push('/game');
    });

    socket.on('roomLeft', () => {
      resetRoom();
      router.push('/dashboard');
    });

    socket.on('error', (msg) => toast.error(msg));

    return () => {
      socket.off('playerJoined');
      socket.off('playerLeft');
      socket.off('gameStarting');
      socket.off('gameStarted');
      socket.off('roomLeft');
      socket.off('error');
    };
  }, [room, router, setRoom, setGameState, resetRoom]);

  const handleLeaveRoom = () => {
    socketEmit.leaveRoom();
  };

  const handleStartGame = () => {
    socketEmit.startGame();
  };

  if (!room) {
    return null;
  }

  const canStart = room.members.length >= 1; // En az 1 oyuncu yeterli, botlar doldurur

  return (
    <div className="auth-bg min-h-screen p-4">
      <div className="max-w-2xl mx-auto">
        {/* Header */}
        <header className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-2xl font-bold text-white">Oda: {room.code}</h1>
            <p className="text-white/60">{room.type === 'private' ? 'Özel Oda' : 'Genel Oda'}</p>
          </div>
          <button
            onClick={handleLeaveRoom}
            className="text-white/60 hover:text-white"
          >
            Ayrıl
          </button>
        </header>

        {/* Countdown */}
        {countdown !== null && (
          <div className="text-center mb-8">
            <div className="text-6xl font-bold text-amber-400">{countdown}</div>
            <div className="text-white/60">Oyun başlıyor...</div>
          </div>
        )}

        {/* Players */}
        <div className="bg-white/10 backdrop-blur-sm rounded-xl p-6 mb-6">
          <h2 className="text-xl font-semibold text-white mb-4">
            Oyuncular ({room.members.length}/4)
          </h2>
          <div className="grid grid-cols-2 gap-4">
            {[0, 1, 2, 3].map((seatIndex) => {
              const member = room.members.find(m => m.seatIndex === seatIndex);
              return (
                <div
                  key={seatIndex}
                  className={`p-4 rounded-lg border-2 ${
                    member
                      ? 'bg-white/10 border-amber-500/50'
                      : 'bg-white/5 border-white/10 border-dashed'
                  }`}
                >
                  {member ? (
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-amber-500 flex items-center justify-center text-white font-bold">
                        {member.username.charAt(0).toUpperCase()}
                      </div>
                      <div>
                        <div className="text-white font-medium">
                          {member.username}
                          {member.isOwner && (
                            <span className="ml-2 text-xs text-amber-400">(Sahip)</span>
                          )}
                          {member.isBot && (
                            <span className="ml-2 text-xs text-blue-400">(Bot)</span>
                          )}
                        </div>
                        <div className="text-white/60 text-sm">Koltuk {seatIndex + 1}</div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-center h-full text-white/40">
                      Boş Koltuk
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Start Button */}
        {isRoomOwner && countdown === null && (
          <button
            onClick={handleStartGame}
            disabled={!canStart}
            className={`w-full py-4 rounded-xl text-lg font-semibold transition-colors ${
              canStart
                ? 'bg-amber-500 text-white hover:bg-amber-600'
                : 'bg-white/10 text-white/40 cursor-not-allowed'
            }`}
          >
            Oyunu Başlat
          </button>
        )}

        {!isRoomOwner && countdown === null && (
          <div className="text-center text-white/60">
            Oda sahibinin oyunu başlatması bekleniyor...
          </div>
        )}
      </div>
    </div>
  );
}

'use client';

import { useEffect, useState, useCallback, useRef, DragEvent } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { getSocket, socketEmit } from '@/lib/socket';
import { useGameStore } from '@/store/gameStore';
import { Tile, TurnInfo, OpenedSet, OpenedGroup } from '@/types/game';
import { useGameLogic } from '@/hooks/useGameLogic';
import {
  TileComponent,
  TILE_COLORS,
  GameHeader,
  ChatPanel,
  HelpModal,
  ForfeitModal,
  GameEndModal,
  OpponentArea,
  TableArea,
  ActionPanel,
  PlayerHand,
} from '@/components/game';
import '@/app/game/game.css';

const TOP_SLOTS = 18;
const BOTTOM_SLOTS = 18;
const TOTAL_SLOTS = TOP_SLOTS + BOTTOM_SLOTS;

type SlotTile = Tile | null;

interface GameEndData {
  winnerName: string;
  winnerOpened: boolean;
  crownPlayerName: string | null;
  winType: string;
  results: Array<{
    playerName: string;
    isWinner: boolean;
    status: string;
    handValue: number;
    okeyCount: number;
    okeyPenalty: number;
    notOpenedPenalty: number;
    totalPenalty: number;
    multiplier: number;
    extraPenalties: number;
    finalScore: number;
  }>;
}

export default function GamePage() {
  const router = useRouter();
  const {
    gameState,
    oderId,
    selectedTiles,
    toggleTileSelection,
    clearSelection,
    updateTurn,
    addTileToHand,
    removeTileFromHand,
    updateHand,
    updateDeckCount,
    addOpenedSet,
    setDiscardTop,
    resetGame,
    setGameState,
  } = useGameStore();

  // Game Logic Hook
  const { perleriBul, ciftSayisiBul, perPuaniHesapla } = useGameLogic(gameState?.okeyInfo || null);

  // Timer state'leri
  const [turnTimer, setTurnTimer] = useState(45);
  const [gameTime, setGameTime] = useState(0);

  // El hesaplama state'leri
  const [elToplam, setElToplam] = useState(0);
  const [hasOpened, setHasOpened] = useState(false);
  const [tookFromDiscard, setTookFromDiscard] = useState(false);

  // Taş işleme state'leri
  const [placementMode, setPlacementMode] = useState(false);
  const [selectedTileForPlacement, setSelectedTileForPlacement] = useState<Tile | null>(null);
  const [tilesPlacedThisTurn, setTilesPlacedThisTurn] = useState(0);

  // Modal state'leri
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [supportSubject, setSupportSubject] = useState('');
  const [supportMessage, setSupportMessage] = useState('');
  const [sendingSupport, setSendingSupport] = useState(false);
  const [showGameMenu, setShowGameMenu] = useState(false);

  // Oyunu bozma oylama state'leri
  const [showForfeitVote, setShowForfeitVote] = useState(false);
  const [forfeitRequester, setForfeitRequester] = useState<string>('');
  const [forfeitVotes, setForfeitVotes] = useState<Record<number, boolean | null>>({});
  const [hasVoted, setHasVoted] = useState(false);

  // Oyun sonu state'leri
  const [showGameEndModal, setShowGameEndModal] = useState(false);
  const [gameEndData, setGameEndData] = useState<GameEndData | null>(null);
  const [autoRedirectTimer, setAutoRedirectTimer] = useState(90);

  // Chat state'leri
  const [showChat, setShowChat] = useState(false);
  const [chatMessages, setChatMessages] = useState<Array<{
    id: string;
    senderId: string;
    senderName: string;
    content: string;
    timestamp: number;
    isMine: boolean;
  }>>([]);
  const [chatInput, setChatInput] = useState('');
  const [unreadCount, setUnreadCount] = useState(0);

  // Local hand state with 36 slots
  const [localHand, setLocalHand] = useState<SlotTile[]>([]);

  // Drag state refs
  const draggedIndexRef = useRef<number>(-1);
  const draggedTileIdRef = useRef<string | null>(null);
  const draggingFromDeckRef = useRef<boolean>(false);
  const draggingFromDiscardRef = useRef<boolean>(false);
  const deckDropSlotRef = useRef<number>(-1);

  // Flying tile animation state
  const [flyingTile, setFlyingTile] = useState<{
    tile: Tile;
    startX: number;
    startY: number;
  } | null>(null);
  const deckRef = useRef<HTMLDivElement>(null);

  // Deck drag state
  const [deckDraggingTile, setDeckDraggingTile] = useState<Tile | null>(null);
  const [deckDragPos, setDeckDragPos] = useState<{x: number, y: number} | null>(null);

  // Sync local hand with gameState
  useEffect(() => {
    if (!gameState?.hand) return;

    setLocalHand(prevLocalHand => {
      if (prevLocalHand.length === 0) {
        const newHand: SlotTile[] = [...gameState.hand];
        while (newHand.length < TOTAL_SLOTS) {
          newHand.push(null);
        }
        return newHand;
      }

      const prevTileIds = new Set(
        prevLocalHand.filter((t): t is Tile => t !== null).map(t => t.id)
      );

      const newTileIds = new Set(gameState.hand.map(t => t.id));

      const updatedHand = prevLocalHand.map(tile => {
        if (tile && !newTileIds.has(tile.id)) {
          return null;
        }
        return tile;
      });

      const newTiles = gameState.hand.filter(t => !prevTileIds.has(t.id));

      for (const newTile of newTiles) {
        const alreadyExists = updatedHand.some(t => t?.id === newTile.id);
        if (alreadyExists) continue;

        let lastTileIndex = -1;
        for (let i = updatedHand.length - 1; i >= 0; i--) {
          if (updatedHand[i] !== null) {
            lastTileIndex = i;
            break;
          }
        }

        const insertIndex = lastTileIndex + 1;
        if (insertIndex < updatedHand.length) {
          updatedHand[insertIndex] = newTile;
        } else {
          updatedHand.push(newTile);
        }
      }

      while (updatedHand.length < TOTAL_SLOTS) {
        updatedHand.push(null);
      }

      return updatedHand;
    });
  }, [gameState?.hand]);

  // Socket event listeners
  useEffect(() => {
    if (!gameState) {
      router.push('/dashboard');
      return;
    }

    const socket = getSocket();

    socket.on('turnChanged', (data: TurnInfo & { deckCount?: number }) => {
      if (data.playerIndex !== gameState.myIndex) {
        setTookFromDiscard(false);
      }
      setPlacementMode(false);
      setSelectedTileForPlacement(null);
      setTilesPlacedThisTurn(0);

      updateTurn(data);
      setTurnTimer(data.timeRemaining);
      clearSelection();
      if (typeof data.deckCount === 'number') {
        updateDeckCount(data.deckCount);
      }
    });

    socket.on('tileDrawn', ({ tile, deckCount, fromDiscard }: { tile: Tile; deckCount: number; fromDiscard?: boolean }) => {
      updateDeckCount(deckCount);

      if (draggingFromDeckRef.current && !fromDiscard) {
        setDeckDraggingTile(tile);
        return;
      }

      if (deckRef.current && !fromDiscard) {
        const rect = deckRef.current.getBoundingClientRect();
        setFlyingTile({
          tile,
          startX: rect.left + rect.width / 2 - 22,
          startY: rect.top + rect.height / 2 - 30,
        });
        setTimeout(() => {
          addTileToHand(tile);
          setFlyingTile(null);
        }, 500);
      } else {
        addTileToHand(tile);
      }

      if (fromDiscard) {
        setTookFromDiscard(true);
        toast.info('Yandan taş aldın! Bu turda mutlaka açmalısın, yoksa +101 ceza!');
      }
    });

    socket.on('playerDrewTile', ({ deckCount }) => {
      updateDeckCount(deckCount);
    });

    socket.on('deckUpdated', ({ deckCount }: { deckCount: number }) => {
      updateDeckCount(deckCount);
    });

    socket.on('playerHandUpdate', ({ deckCount }: { deckCount: number }) => {
      updateDeckCount(deckCount);
    });

    socket.on('tileDiscarded', ({ playerIndex, tile, deckCount }: { playerIndex: number; tile: Tile; deckCount?: number }) => {
      if (playerIndex === gameState.myIndex) {
        removeTileFromHand(tile.id);
      }
      setDiscardTop(tile, playerIndex);
      if (typeof deckCount === 'number') {
        updateDeckCount(deckCount);
      }
    });

    socket.on('discardReturned', ({ playerIndex, returnedTile, deckCount }: { playerIndex: number; returnedTile: Tile; deckCount: number }) => {
      setDiscardTop(returnedTile, playerIndex);
      updateDeckCount(deckCount);

      if (playerIndex === gameState.myIndex) {
        setTookFromDiscard(false);
        removeTileFromHand(returnedTile.id);
        toast.info('Taş çöpe geri verildi, desteden yeni taş çekildi.');
      }
    });

    socket.on('groupOpened', (group: OpenedSet) => {
      addOpenedSet(group);
      if (group.playerIndex === gameState.myIndex) {
        group.tiles.forEach(t => removeTileFromHand(t.id));
        setHasOpened(true);
      }
    });

    socket.on('groupUpdated', ({ group, addedTile, removedJoker }: {
      group: OpenedSet;
      addedTile: Tile;
      removedJoker?: Tile;
    }) => {
      if (gameState.openedSets) {
        const updatedSets = gameState.openedSets.map(s =>
          s.id === group.id ? group : s
        );
        setGameState({ ...gameState, openedSets: updatedSets });
      }

      if (removedJoker) {
        removeTileFromHand(addedTile.id);
        addTileToHand(removedJoker);
        setTilesPlacedThisTurn(prev => prev + 1);
      } else {
        removeTileFromHand(addedTile.id);
        setTilesPlacedThisTurn(prev => prev + 1);
      }

      setPlacementMode(false);
      setSelectedTileForPlacement(null);
    });

    socket.on('handSorted', (hand: Tile[]) => {
      updateHand(hand);
    });

    socket.on('gameEnded', (data?: {
      roomId?: string;
      winnerId?: string;
      winnerIndex: number;
      winType?: string;
      winTypeText?: string;
      results: Array<{
        oderId?: string;
        username?: string;
        seatIndex?: number;
        position?: number;
        score?: number;
        penalty?: number;
        handValue?: number;
        okeyCount?: number;
        okeyPenalty?: number;
        notOpenedPenalty?: number;
        multiplier?: number;
        extraPenalties?: number;
        finalScore?: number;
        hasOpened?: boolean;
        coinsWon?: number;
        coinsLost?: number;
      }>;
      duration?: number;
    }) => {
      toast.success('Oyun bitti!');

      if (data && data.results && Array.isArray(data.results) && gameState) {
        const playerNameMap: Record<string, string> = {};
        const playerNameBySeat: Record<number, string> = {};

        if (gameState.players && Array.isArray(gameState.players)) {
          gameState.players.forEach((player, idx) => {
            if (player) {
              if (player.id) playerNameMap[player.id] = player.username || `Oyuncu ${idx + 1}`;
              playerNameBySeat[idx] = player.username || `Oyuncu ${idx + 1}`;
            }
          });
        }

        const results = data.results.map((r, idx) => {
          const seatIndex = typeof r.seatIndex === 'number' ? r.seatIndex : idx;
          const oderId = r.oderId || '';
          const handValue = typeof r.handValue === 'number' ? r.handValue : (typeof r.penalty === 'number' ? r.penalty : 0);
          const okeyCount = typeof r.okeyCount === 'number' ? r.okeyCount : 0;
          const okeyPenalty = typeof r.okeyPenalty === 'number' ? r.okeyPenalty : 0;
          const notOpenedPenalty = typeof r.notOpenedPenalty === 'number' ? r.notOpenedPenalty : 0;
          const totalPenalty = typeof r.penalty === 'number' ? r.penalty : (handValue + okeyPenalty + notOpenedPenalty);
          const multiplier = typeof r.multiplier === 'number' ? r.multiplier : 1;
          const extraPenalties = typeof r.extraPenalties === 'number' ? r.extraPenalties : 0;
          const finalScore = typeof r.finalScore === 'number' ? r.finalScore : 0;
          const hasOpenedFlag = r.hasOpened === true;
          const position = typeof r.position === 'number' ? r.position : idx + 1;

          let playerName = r.username;
          if (!playerName && oderId && playerNameMap[oderId]) {
            playerName = playerNameMap[oderId];
          }
          if (!playerName && playerNameBySeat[seatIndex]) {
            playerName = playerNameBySeat[seatIndex];
          }
          if (!playerName) {
            playerName = `Oyuncu ${seatIndex + 1}`;
          }

          const isWinner = position === 1;
          const status = hasOpenedFlag ? 'Açtı' : 'Açmadı';

          return {
            playerName,
            isWinner,
            status,
            handValue,
            okeyCount,
            okeyPenalty,
            notOpenedPenalty,
            totalPenalty,
            multiplier,
            extraPenalties,
            finalScore,
          };
        });

        const openedPlayers = results.filter(r => r.status === 'Açtı');
        let crownPlayerName: string | null = null;
        if (openedPlayers.length > 0) {
          openedPlayers.sort((a, b) => a.totalPenalty - b.totalPenalty);
          crownPlayerName = openedPlayers[0].playerName;
        }

        results.sort((a, b) => {
          if (a.status === 'Açtı' && b.status !== 'Açtı') return -1;
          if (a.status !== 'Açtı' && b.status === 'Açtı') return 1;
          return a.totalPenalty - b.totalPenalty;
        });

        const winnerIdx = typeof data.winnerIndex === 'number' ? data.winnerIndex : 0;
        const winner = data.results.find(r => r.position === 1);
        let winnerName = winner?.username;
        if (!winnerName && winner?.oderId && playerNameMap[winner.oderId]) {
          winnerName = playerNameMap[winner.oderId];
        }
        if (!winnerName && playerNameBySeat[winnerIdx]) {
          winnerName = playerNameBySeat[winnerIdx];
        }
        if (!winnerName) {
          winnerName = 'Kazanan';
        }

        const winnerOpened = winner?.hasOpened === true;

        setGameEndData({
          winnerName,
          winnerOpened,
          crownPlayerName,
          winType: data.winTypeText || 'Normal Bitiş',
          results,
        });
      }

      setShowGameEndModal(true);
      setAutoRedirectTimer(90);
    });

    socket.on('gameRestarted', () => {
      toast.info('Oyun yeniden başlatılıyor...');
      setHasOpened(false);
      setTookFromDiscard(false);
      setShowForfeitVote(false);
    });

    socket.on('gameStarted', (state: typeof gameState) => {
      setGameState(state);
      setHasOpened(false);
      setTookFromDiscard(false);
      setTurnTimer(40);
      setGameTime(0);
      toast.success('Yeni oyun başladı!');
    });

    socket.on('turnTimeout', (playerIndex: number) => {
      if (playerIndex === gameState.myIndex) {
        toast.warning('Süreniz doldu!');
      }
    });

    socket.on('penalty', ({ amount, reason }: { amount: number; reason: string }) => {
      toast.error(`+${amount} ceza: ${reason}`);
    });

    socket.on('error', (msg) => toast.error(msg));

    socket.on('cancelVoteStarted', ({ proposer, votes }: { proposer: string; votes: Record<number, string> }) => {
      setForfeitRequester(proposer);
      setShowForfeitVote(true);
      const boolVotes: Record<number, boolean | null> = {};
      Object.entries(votes).forEach(([key, val]) => {
        boolVotes[Number(key)] = val === 'yes' ? true : val === 'no' ? false : null;
      });
      setForfeitVotes(boolVotes);
      const myIdx = gameState?.myIndex;
      if (myIdx !== undefined && votes[myIdx] !== undefined) {
        setHasVoted(true);
      } else {
        setHasVoted(false);
      }
      toast.info(`${proposer} oyunu bozmak istiyor!`);
    });

    socket.on('cancelVoteUpdate', ({ votes }: { votes: Record<number, string> }) => {
      const boolVotes: Record<number, boolean | null> = {};
      Object.entries(votes).forEach(([key, val]) => {
        boolVotes[Number(key)] = val === 'yes' ? true : val === 'no' ? false : null;
      });
      setForfeitVotes(boolVotes);
    });

    socket.on('cancelVoteResult', ({ accepted }: { accepted: boolean }) => {
      setShowForfeitVote(false);
      if (accepted) {
        toast.success('Oylama kabul edildi! Oyun yeniden başlıyor...');
      } else {
        toast.info('Oylama reddedildi. Oyun devam ediyor.');
      }
    });

    socket.on('messageReceived', ({ senderId, senderName, content, timestamp }: {
      senderId: string;
      senderName: string;
      content: string;
      timestamp: number;
    }) => {
      const isMine = senderId === oderId;
      const newMessage = {
        id: `msg_${timestamp}_${Math.random()}`,
        senderId,
        senderName,
        content,
        timestamp,
        isMine,
      };
      setChatMessages(prev => [...prev, newMessage]);

      if (!isMine) {
        try {
          const audioCtx = new (window.AudioContext || (window as typeof window & { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
          const oscillator = audioCtx.createOscillator();
          const gainNode = audioCtx.createGain();
          oscillator.connect(gainNode);
          gainNode.connect(audioCtx.destination);
          oscillator.frequency.value = 800;
          oscillator.type = 'sine';
          gainNode.gain.setValueAtTime(0.3, audioCtx.currentTime);
          gainNode.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.2);
          oscillator.start(audioCtx.currentTime);
          oscillator.stop(audioCtx.currentTime + 0.2);
        } catch {}
        setUnreadCount(prev => prev + 1);
      }
    });

    return () => {
      socket.off('turnChanged');
      socket.off('tileDrawn');
      socket.off('playerDrewTile');
      socket.off('deckUpdated');
      socket.off('playerHandUpdate');
      socket.off('tileDiscarded');
      socket.off('groupOpened');
      socket.off('groupUpdated');
      socket.off('handSorted');
      socket.off('gameEnded');
      socket.off('gameRestarted');
      socket.off('gameStarted');
      socket.off('turnTimeout');
      socket.off('penalty');
      socket.off('error');
      socket.off('cancelVoteStarted');
      socket.off('cancelVoteUpdate');
      socket.off('cancelVoteResult');
      socket.off('messageReceived');
    };
  }, [gameState, router, oderId, updateTurn, addTileToHand, removeTileFromHand, updateHand, updateDeckCount, addOpenedSet, setDiscardTop, clearSelection, resetGame, setGameState]);

  // Turn timer
  useEffect(() => {
    if (!gameState) return;
    const interval = setInterval(() => {
      setTurnTimer(prev => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [gameState?.currentTurn?.playerIndex]);

  // Game timer
  useEffect(() => {
    if (!gameState) return;
    const interval = setInterval(() => {
      setGameTime(prev => prev + 1);
    }, 1000);
    return () => clearInterval(interval);
  }, [gameState]);

  // Auto redirect timer
  useEffect(() => {
    if (!showGameEndModal) return;
    const interval = setInterval(() => {
      setAutoRedirectTimer(prev => {
        if (prev <= 1) {
          resetGame();
          router.push('/dashboard');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [showGameEndModal, resetGame, router]);

  // El hesaplama
  useEffect(() => {
    if (!localHand.length) return;
    const perler = perleriBul(localHand);
    let toplam = 0;
    perler.forEach(per => {
      toplam += per.score;
    });
    setElToplam(toplam);
  }, [localHand, perleriBul]);

  // Chat açıldığında unread sıfırla
  useEffect(() => {
    if (showChat) {
      setUnreadCount(0);
    }
  }, [showChat, chatMessages]);

  // Handlers
  const handleDrawFromDeck = useCallback(() => {
    socketEmit.drawFromDeck();
  }, []);

  const handleDrawFromDiscard = useCallback(() => {
    socketEmit.drawFromDiscard();
  }, []);

  const handleDiscardTile = useCallback((tileId: string) => {
    socketEmit.discardTile(tileId);
    clearSelection();
  }, [clearSelection]);

  const handleReturnDiscardTile = useCallback(() => {
    socketEmit.returnDiscardAndDrawDeck();
  }, []);

  const handleSelectTileForPlacement = useCallback((tile: Tile) => {
    if (!hasOpened) {
      toast.error('Taş işlemek için önce el açmalısınız!');
      return;
    }
    if (tilesPlacedThisTurn >= 2) {
      toast.error('Bu turda en fazla 2 taş işleyebilirsiniz!');
      return;
    }
    setSelectedTileForPlacement(tile);
    setPlacementMode(true);
  }, [hasOpened, tilesPlacedThisTurn]);

  const handlePlaceTileOnGroup = useCallback((groupId: string, action: 'add_start' | 'add_end' | 'add' | 'replace_joker') => {
    if (!selectedTileForPlacement) {
      toast.error('Önce bir taş seçin!');
      return;
    }
    socketEmit.placeTileOnGroup(selectedTileForPlacement.id, groupId, action);
  }, [selectedTileForPlacement]);

  const handleCancelPlacement = useCallback(() => {
    setPlacementMode(false);
    setSelectedTileForPlacement(null);
  }, []);

  const canPlaceOnGroup = useCallback((tile: Tile | null, group: OpenedGroup): { canPlace: boolean; action: 'add_start' | 'add_end' | 'add' | 'replace_joker' | null } => {
    if (!tile || !gameState?.okeyInfo) return { canPlace: false, action: null };

    const isOkeyTileFn = (t: Tile): boolean => {
      if (t.isFakeOkey) return true;
      return t.color === gameState.okeyInfo!.color && t.number === gameState.okeyInfo!.number;
    };

    if (group.type === 'series') {
      const normalTiles = group.tiles.filter(t => !isOkeyTileFn(t) && t.number !== null);
      if (normalTiles.length === 0) return { canPlace: false, action: null };

      const seriesColor = normalTiles[0].color;
      if (!isOkeyTileFn(tile) && tile.color !== seriesColor) {
        const jokerIdx = group.tiles.findIndex(t => isOkeyTileFn(t));
        if (jokerIdx !== -1 && tile.color === seriesColor) {
          const numbers = normalTiles.map(t => t.number!).sort((a, b) => a - b);
          const minNum = numbers[0];
          const maxNum = numbers[numbers.length - 1];
          const missingNumbers: number[] = [];
          for (let n = minNum; n <= maxNum; n++) {
            if (!numbers.includes(n)) missingNumbers.push(n);
          }
          if (tile.number !== null && missingNumbers.includes(tile.number)) {
            return { canPlace: true, action: 'replace_joker' };
          }
        }
        return { canPlace: false, action: null };
      }

      const numbers = normalTiles.map(t => t.number!).sort((a, b) => a - b);
      const minNum = numbers[0];
      const maxNum = numbers[numbers.length - 1];

      if (isOkeyTileFn(tile)) {
        if (minNum > 1) return { canPlace: true, action: 'add_start' };
        if (maxNum < 13) return { canPlace: true, action: 'add_end' };
        return { canPlace: false, action: null };
      }

      if (tile.number !== null && tile.number === minNum - 1 && tile.number >= 1) {
        return { canPlace: true, action: 'add_start' };
      }
      if (tile.number !== null && tile.number === maxNum + 1 && tile.number <= 13) {
        return { canPlace: true, action: 'add_end' };
      }

      const jokerIdx = group.tiles.findIndex(t => isOkeyTileFn(t));
      if (jokerIdx !== -1 && tile.color === seriesColor) {
        const missingNumbers: number[] = [];
        for (let n = minNum; n <= maxNum; n++) {
          if (!numbers.includes(n)) missingNumbers.push(n);
        }
        if (tile.number !== null && missingNumbers.includes(tile.number)) {
          return { canPlace: true, action: 'replace_joker' };
        }
      }
    }

    if (group.type === 'set') {
      if (group.tiles.length >= 4) {
        const jokerIdx = group.tiles.findIndex(t => isOkeyTileFn(t));
        if (jokerIdx !== -1 && !isOkeyTileFn(tile)) {
          const normalTiles = group.tiles.filter(t => !isOkeyTileFn(t));
          const setNumber = normalTiles[0]?.number;
          const existingColors = normalTiles.map(t => t.color);
          if (tile.number === setNumber && !existingColors.includes(tile.color)) {
            return { canPlace: true, action: 'replace_joker' };
          }
        }
        return { canPlace: false, action: null };
      }

      if (isOkeyTileFn(tile)) return { canPlace: true, action: 'add' };

      const normalTiles = group.tiles.filter(t => !isOkeyTileFn(t));
      if (normalTiles.length === 0) return { canPlace: false, action: null };

      const setNumber = normalTiles[0].number;
      if (tile.number !== setNumber) return { canPlace: false, action: null };

      const existingColors = normalTiles.map(t => t.color);
      if (!existingColors.includes(tile.color)) {
        return { canPlace: true, action: 'add' };
      }
    }

    if (group.type === 'pairs') {
      const firstTile = group.tiles[0];
      if (!firstTile) return { canPlace: false, action: null };
      if (isOkeyTileFn(tile)) return { canPlace: true, action: 'add' };
      if (tile.color === firstTile.color && tile.number === firstTile.number) {
        return { canPlace: true, action: 'add' };
      }
    }

    return { canPlace: false, action: null };
  }, [gameState?.okeyInfo]);

  // Drag handlers
  const handleDragStart = useCallback((e: DragEvent<HTMLDivElement>, index: number, tileId: string) => {
    draggedIndexRef.current = index;
    draggedTileIdRef.current = tileId;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', tileId);
    (e.target as HTMLElement).classList.add('dragging');
  }, []);

  const handleDragEnd = useCallback((e: DragEvent<HTMLDivElement>) => {
    (e.target as HTMLElement).classList.remove('dragging');
    setTimeout(() => {
      draggedIndexRef.current = -1;
      draggedTileIdRef.current = null;
    }, 100);
  }, []);

  const handleSlotDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.classList.add('drag-over');
  }, []);

  const handleSlotDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.currentTarget.classList.remove('drag-over');
  }, []);

  const handleSlotDrop = useCallback((e: DragEvent<HTMLDivElement>, targetIndex: number) => {
    e.preventDefault();
    e.currentTarget.classList.remove('drag-over');

    const sourceIndex = draggedIndexRef.current;
    if (sourceIndex === -1 || sourceIndex === targetIndex) return;

    setLocalHand(prevHand => {
      const newHand = [...prevHand];
      const sourceTile = newHand[sourceIndex];
      if (!sourceTile) return prevHand;

      newHand[sourceIndex] = newHand[targetIndex];
      newHand[targetIndex] = sourceTile;

      return newHand;
    });
  }, []);

  const handleDiscardDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.classList.add('drag-over');
  }, []);

  const handleDiscardDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.currentTarget.classList.remove('drag-over');
  }, []);

  const handleDiscardDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.classList.remove('drag-over');

    const tileId = e.dataTransfer.getData('text/plain') || draggedTileIdRef.current;
    if (tileId) {
      handleDiscardTile(tileId);
    }
  }, [handleDiscardTile]);

  // Deck drag handlers
  const handleDeckMouseDown = useCallback((e: React.MouseEvent) => {
    const myTurn = gameState?.currentTurn?.playerIndex === gameState?.myIndex;
    const drawPhase = gameState?.currentTurn?.phase === 'draw';
    if (!myTurn || !drawPhase) return;
    e.preventDefault();
    draggingFromDeckRef.current = true;
    setDeckDragPos({ x: e.clientX - 22, y: e.clientY - 30 });
    socketEmit.drawFromDeck();
  }, [gameState?.currentTurn, gameState?.myIndex]);

  const handleDeckMouseMove = useCallback((e: MouseEvent) => {
    if (!draggingFromDeckRef.current || !deckDraggingTile) return;
    setDeckDragPos({ x: e.clientX - 22, y: e.clientY - 30 });
  }, [deckDraggingTile]);

  const handleDeckMouseUp = useCallback(() => {
    if (!draggingFromDeckRef.current) return;
    draggingFromDeckRef.current = false;

    if (deckDraggingTile) {
      const targetSlot = deckDropSlotRef.current;

      if (targetSlot >= 0 && targetSlot < TOTAL_SLOTS) {
        setLocalHand(prev => {
          const newHand = [...prev];
          if (newHand[targetSlot] !== null) {
            const emptySlot = newHand.findIndex(s => s === null);
            if (emptySlot !== -1) {
              if (emptySlot > targetSlot) {
                for (let i = emptySlot; i > targetSlot; i--) {
                  newHand[i] = newHand[i - 1];
                }
              } else {
                for (let i = emptySlot; i < targetSlot; i++) {
                  newHand[i] = newHand[i + 1];
                }
              }
            }
          }
          newHand[targetSlot] = deckDraggingTile;
          return newHand;
        });
      } else {
        setLocalHand(prev => {
          const newHand = [...prev];
          let lastTileIndex = -1;
          for (let i = newHand.length - 1; i >= 0; i--) {
            if (newHand[i] !== null) {
              lastTileIndex = i;
              break;
            }
          }
          const insertIndex = lastTileIndex + 1;
          if (insertIndex < TOTAL_SLOTS) {
            newHand[insertIndex] = deckDraggingTile;
          }
          return newHand;
        });
      }

      addTileToHand(deckDraggingTile);
    }

    setDeckDraggingTile(null);
    setDeckDragPos(null);
    deckDropSlotRef.current = -1;
  }, [deckDraggingTile, addTileToHand]);

  useEffect(() => {
    if (draggingFromDeckRef.current || deckDraggingTile) {
      window.addEventListener('mousemove', handleDeckMouseMove);
      window.addEventListener('mouseup', handleDeckMouseUp);
      return () => {
        window.removeEventListener('mousemove', handleDeckMouseMove);
        window.removeEventListener('mouseup', handleDeckMouseUp);
      };
    }
  }, [handleDeckMouseMove, handleDeckMouseUp, deckDraggingTile]);

  // Discard tile drag handlers
  const handleDiscardTileDragStart = useCallback((e: DragEvent<HTMLDivElement>) => {
    draggingFromDiscardRef.current = true;
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', 'discard');
    const tileElement = e.currentTarget.querySelector('.tile');
    if (tileElement) {
      e.dataTransfer.setDragImage(tileElement as HTMLElement, 22, 30);
    }
  }, []);

  const handleDiscardTileDragEnd = useCallback(() => {
    draggingFromDiscardRef.current = false;
  }, []);

  const handleIstekaDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (draggingFromDiscardRef.current) {
      e.preventDefault();
      e.currentTarget.classList.add('deck-drop-target');
    }
  }, []);

  const handleIstekaDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.currentTarget.classList.remove('deck-drop-target');
  }, []);

  const handleIstekaDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.currentTarget.classList.remove('deck-drop-target');
    if (draggingFromDiscardRef.current) {
      e.preventDefault();
      draggingFromDiscardRef.current = false;
      handleDrawFromDiscard();
    }
  }, [handleDrawFromDiscard]);

  // Menu handlers
  const handleLeaveTable = useCallback(() => {
    if (confirm('Masadan ayrılmak istediğinize emin misiniz?')) {
      socketEmit.leaveRoom?.();
      resetGame();
      router.push('/dashboard');
    }
  }, [resetGame, router]);

  const handleForfeitGame = useCallback(() => {
    socketEmit.requestForfeit?.();

    const realPlayerCount = gameState?.players?.filter(
      p => !(p.isBot || p.username?.startsWith('Bot'))
    ).length || 0;

    if (realPlayerCount <= 1) {
      toast.info('Tek oyuncu olduğunuz için oylama gerekmeden oyun yeniden başlatılıyor...');
      return;
    }

    const myPlayer = gameState?.players?.find((_, idx) => idx === gameState?.myIndex);
    const myName = myPlayer?.username || 'Sen';
    setForfeitRequester(myName);
    setShowForfeitVote(true);
    setHasVoted(true);

    if (gameState?.myIndex !== undefined) {
      setForfeitVotes({ [gameState.myIndex]: true });
    }

    toast.info('Oyunu bozma oylaması başlatıldı...');
  }, [gameState?.myIndex, gameState?.players]);

  const handleForfeitVote = useCallback((vote: boolean) => {
    socketEmit.voteForfeit?.(vote);
    setHasVoted(true);
  }, []);

  const handleSendSupport = useCallback(async () => {
    if (!supportSubject.trim() || !supportMessage.trim()) {
      toast.error('Lütfen konu ve mesajı doldurun');
      return;
    }

    setSendingSupport(true);
    try {
      const response = await fetch('/api/support', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subject: supportSubject, message: supportMessage }),
      });

      if (!response.ok) {
        throw new Error('Mesaj gönderilemedi');
      }

      toast.success('Mesajınız gönderildi! En kısa sürede dönüş yapılacaktır.');
      setSupportSubject('');
      setSupportMessage('');
      setShowHelpModal(false);
    } catch {
      toast.error('Mesaj gönderilemedi, lütfen tekrar deneyin');
    } finally {
      setSendingSupport(false);
    }
  }, [supportSubject, supportMessage]);

  const handleCloseSupport = useCallback(() => {
    setSupportSubject('');
    setSupportMessage('');
    setShowHelpModal(false);
  }, []);

  const handleGoToDashboard = useCallback(() => {
    setShowGameEndModal(false);
    resetGame();
    router.push('/dashboard');
  }, [resetGame, router]);

  // Chat handlers
  const handleSendChat = useCallback(() => {
    if (!chatInput.trim()) return;
    socketEmit.sendMessage(chatInput.trim());
    setChatInput('');
  }, [chatInput]);

  // Sorting handlers
  const sortByPairs = useCallback(() => {
    const tiles = localHand.filter((t): t is Tile => t !== null);
    if (tiles.length === 0) return;

    const fakeOkeys = tiles.filter(t => t.isFakeOkey);
    const normalTiles = tiles.filter(t => !t.isFakeOkey);

    const groups: Record<string, Tile[]> = {};
    normalTiles.forEach(t => {
      const key = `${t.color}-${t.number}`;
      if (!groups[key]) groups[key] = [];
      groups[key].push(t);
    });

    const pairs: Tile[][] = [];
    const singles: Tile[] = [];

    Object.values(groups).forEach(group => {
      while (group.length >= 2) {
        pairs.push([group.pop()!, group.pop()!]);
      }
      if (group.length === 1) {
        singles.push(group[0]);
      }
    });

    const newHand: SlotTile[] = [];

    pairs.forEach((pair, idx) => {
      newHand.push(pair[0]);
      newHand.push(pair[1]);
      if (idx < pairs.length - 1) {
        newHand.push(null);
      }
    });

    if (pairs.length > 0 && singles.length > 0) {
      newHand.push(null);
    }

    singles.forEach(t => newHand.push(t));

    if (singles.length > 0 && fakeOkeys.length > 0) {
      newHand.push(null);
    }

    fakeOkeys.forEach(t => newHand.push(t));

    while (newHand.length < TOTAL_SLOTS) {
      newHand.push(null);
    }

    setLocalHand(newHand);
  }, [localHand]);

  const sortBySeries = useCallback(() => {
    const tiles = localHand.filter((t): t is Tile => t !== null);
    if (tiles.length === 0) return;

    const fakeOkeys = tiles.filter(t => t.isFakeOkey);
    const normalTiles = tiles.filter(t => !t.isFakeOkey && t.color !== null && t.number !== null);

    const byColor: Record<number, Tile[]> = {};
    normalTiles.forEach(t => {
      if (t.color === null) return;
      if (!byColor[t.color]) byColor[t.color] = [];
      byColor[t.color].push(t);
    });

    const allSeries: { tiles: Tile[]; score: number }[] = [];

    Object.values(byColor).forEach(colorTiles => {
      colorTiles.sort((a, b) => (a.number ?? 0) - (b.number ?? 0));

      let i = 0;
      while (i < colorTiles.length) {
        const series: Tile[] = [colorTiles[i]];
        let j = i + 1;

        while (j < colorTiles.length && (colorTiles[j].number ?? 0) === (series[series.length - 1].number ?? 0) + 1) {
          series.push(colorTiles[j]);
          j++;
        }

        if (series.length >= 3) {
          const score = perPuaniHesapla(series);
          allSeries.push({ tiles: series, score });
        }
        i = j > i + 1 ? j : i + 1;
      }
    });

    const byNumber: Record<number, Tile[]> = {};
    normalTiles.forEach(t => {
      if (t.number === null) return;
      if (!byNumber[t.number]) byNumber[t.number] = [];
      byNumber[t.number].push(t);
    });

    const allPers: { tiles: Tile[]; score: number }[] = [];

    Object.values(byNumber).forEach(numTiles => {
      const uniqueColors = new Map<number, Tile>();
      numTiles.forEach(t => {
        if (t.color !== null && !uniqueColors.has(t.color)) {
          uniqueColors.set(t.color, t);
        }
      });

      if (uniqueColors.size >= 3) {
        const perTiles = Array.from(uniqueColors.values());
        const score = perPuaniHesapla(perTiles);
        allPers.push({ tiles: perTiles, score });
      }
    });

    const allGroups = [...allSeries, ...allPers].sort((a, b) => b.score - a.score);
    const usedIds = new Set<string>();
    const selectedGroups: { tiles: Tile[]; score: number }[] = [];

    allGroups.forEach(group => {
      const hasUsedTile = group.tiles.some(t => usedIds.has(t.id));
      if (!hasUsedTile) {
        selectedGroups.push(group);
        group.tiles.forEach(t => usedIds.add(t.id));
      }
    });

    const remaining = normalTiles.filter(t => !usedIds.has(t.id));
    remaining.sort((a, b) => {
      if ((a.color ?? 0) !== (b.color ?? 0)) return (a.color ?? 0) - (b.color ?? 0);
      return (a.number ?? 0) - (b.number ?? 0);
    });

    const newHand: SlotTile[] = [];

    selectedGroups.forEach(group => {
      group.tiles.forEach(t => newHand.push(t));
      newHand.push(null);
    });

    if (remaining.length > 0) {
      remaining.forEach(t => newHand.push(t));
      newHand.push(null);
    }

    fakeOkeys.forEach(t => newHand.push(t));

    while (newHand.length < TOTAL_SLOTS) {
      newHand.push(null);
    }

    setLocalHand(newHand);
  }, [localHand, perPuaniHesapla]);

  // Open handlers
  const handleOpenSeri = useCallback(() => {
    const perler = perleriBul(localHand);

    if (perler.length === 0) {
      toast.error('Geçerli grup yok. Taşları boşluk bırakarak grupla.');
      return;
    }

    const toplam = perler.reduce((sum, p) => sum + p.score, 0);

    if (!hasOpened && toplam < 101) {
      toast.error(`İlk açılış için en az 101 puan gerekli (${toplam} puan)`);
      return;
    }

    const groups: string[][] = perler.map(per => per.tiles.map(t => t.id));

    if (!hasOpened) {
      socketEmit.openMultipleGroups(groups);
    } else {
      groups.forEach(group => {
        socketEmit.openSeries(group);
      });
    }
    clearSelection();
  }, [localHand, hasOpened, perleriBul, clearSelection]);

  const handleOpenCift = useCallback(() => {
    const allTileIds = localHand.filter((t): t is Tile => t !== null).map(t => t.id);

    if (allTileIds.length === 0) {
      toast.error('Elde taş yok');
      return;
    }

    socketEmit.openPairs(allTileIds);
    clearSelection();
  }, [localHand, clearSelection]);

  // Render
  if (!gameState) {
    return null;
  }

  const isMyTurn = gameState.currentTurn?.playerIndex === gameState.myIndex;
  const isDrawPhase = gameState.currentTurn?.phase === 'draw';
  const isPlayPhase = gameState.currentTurn?.phase === 'play';

  const getOpponent = (relativePosition: number) => {
    const index = (gameState.myIndex + relativePosition) % 4;
    return gameState.players[index];
  };

  const leftOpponent = getOpponent(1);
  const topOpponent = getOpponent(2);
  const rightOpponent = getOpponent(3);

  return (
    <div className={`game-screen ${isMyTurn ? 'my-turn-zoom' : ''}`}>
      {/* Header */}
      <GameHeader
        gameState={gameState}
        isMyTurn={isMyTurn}
        turnTimer={turnTimer}
        gameTime={gameTime}
        showChat={showChat}
        setShowChat={setShowChat}
        showGameMenu={showGameMenu}
        setShowGameMenu={setShowGameMenu}
        unreadCount={unreadCount}
        onLeaveTable={handleLeaveTable}
        onForfeitGame={handleForfeitGame}
        onShowHelp={() => setShowHelpModal(true)}
      />

      {/* Chat Panel */}
      <ChatPanel
        show={showChat}
        onClose={() => setShowChat(false)}
        messages={chatMessages}
        inputValue={chatInput}
        onInputChange={setChatInput}
        onSend={handleSendChat}
      />

      {/* Modals */}
      <HelpModal
        show={showHelpModal}
        onClose={handleCloseSupport}
        supportSubject={supportSubject}
        setSupportSubject={setSupportSubject}
        supportMessage={supportMessage}
        setSupportMessage={setSupportMessage}
        onSend={handleSendSupport}
        sending={sendingSupport}
      />

      <ForfeitModal
        show={showForfeitVote}
        requester={forfeitRequester}
        votes={forfeitVotes}
        hasVoted={hasVoted}
        onVote={handleForfeitVote}
        gameState={gameState}
      />

      <GameEndModal
        show={showGameEndModal}
        data={gameEndData}
        autoRedirectTimer={autoRedirectTimer}
        onGoToDashboard={handleGoToDashboard}
      />

      {/* Game Board */}
      <div className="game-board">
        {/* Opponents */}
        <OpponentArea
          opponent={topOpponent}
          position="top"
          isActive={gameState.currentTurn?.playerIndex === ((gameState.myIndex + 2) % 4)}
          turnTimer={turnTimer}
          playerIndex={(gameState.myIndex + 2) % 4}
        />

        <OpponentArea
          opponent={leftOpponent}
          position="left"
          isActive={gameState.currentTurn?.playerIndex === ((gameState.myIndex + 1) % 4)}
          turnTimer={turnTimer}
          playerIndex={(gameState.myIndex + 1) % 4}
        />

        <OpponentArea
          opponent={rightOpponent}
          position="right"
          isActive={gameState.currentTurn?.playerIndex === ((gameState.myIndex + 3) % 4)}
          turnTimer={turnTimer}
          playerIndex={(gameState.myIndex + 3) % 4}
        />

        {/* Table Area */}
        <TableArea
          gameState={gameState}
          isMyTurn={isMyTurn}
          isDrawPhase={isDrawPhase}
          turnTimer={turnTimer}
          flyingTile={flyingTile}
          deckRef={deckRef}
          placementMode={placementMode}
          selectedTileForPlacement={selectedTileForPlacement}
          canPlaceOnGroup={canPlaceOnGroup}
          onDeckMouseDown={handleDeckMouseDown}
          onPlaceTileOnGroup={handlePlaceTileOnGroup}
          onDrawFromDiscard={handleDrawFromDiscard}
          onDiscardDrop={handleDiscardDrop}
          onDiscardDragOver={handleDiscardDragOver}
          onDiscardDragLeave={handleDiscardDragLeave}
          onDiscardTileDragStart={handleDiscardTileDragStart}
          onDiscardTileDragEnd={handleDiscardTileDragEnd}
        />
      </div>

      {/* Turn Banner */}
      {isMyTurn && !placementMode && (
        <div className="turn-banner">
          🎯 {isDrawPhase ? 'TAŞ ÇEK!' : 'BİR TAŞ AT!'}
          {tookFromDiscard && isPlayPhase && !hasOpened && (
            <>
              <span className="warning-text">⚠️ AÇMAK ZORUNDASIN!</span>
              <button className="return-discard-btn" onClick={handleReturnDiscardTile}>
                ↩️ Taşı Geri Ver
              </button>
            </>
          )}
        </div>
      )}

      {/* Placement Mode Banner */}
      {placementMode && selectedTileForPlacement && (
        <div className="placement-banner">
          <div className="placement-info">
            <span className="placement-icon">🎯</span>
            <span className="placement-text">
              Taş İşleme: <strong>{selectedTileForPlacement.isFakeOkey ? 'JOKER' : `${selectedTileForPlacement.number}`}</strong> taşını bir gruba ekleyin
            </span>
            <span className="placement-count">({tilesPlacedThisTurn}/2 işlem)</span>
          </div>
          <button className="cancel-placement-btn" onClick={handleCancelPlacement}>
            ✕ İptal
          </button>
        </div>
      )}

      {/* Return Discard Button */}
      {isMyTurn && isPlayPhase && tookFromDiscard && !hasOpened && (
        <div className="return-discard-container">
          <button className="return-discard-btn-large" onClick={handleReturnDiscardTile}>
            ↩️ Taşı Geri Ver ve Desteden Çek
          </button>
        </div>
      )}

      {/* Action Panel */}
      <ActionPanel
        isMyTurn={isMyTurn}
        isPlayPhase={isPlayPhase}
        hasOpened={hasOpened}
        tilesPlacedThisTurn={tilesPlacedThisTurn}
        hasOpenedSets={!!(gameState.openedSets && gameState.openedSets.length > 0)}
        selectedTilesCount={selectedTiles.length}
        onOpenSeri={handleOpenSeri}
        onOpenCift={handleOpenCift}
        onGeriTopla={clearSelection}
        onTasIsle={() => {
          if (selectedTiles.length === 1) {
            const selectedTile = localHand.find(t => t && t.id === selectedTiles[0]);
            if (selectedTile) {
              handleSelectTileForPlacement(selectedTile);
            }
          }
        }}
      />

      {/* Player Hand */}
      <PlayerHand
        localHand={localHand}
        selectedTiles={selectedTiles}
        elToplam={elToplam}
        isMyTurn={isMyTurn}
        isPlayPhase={isPlayPhase}
        hasOpened={hasOpened}
        tilesPlacedThisTurn={tilesPlacedThisTurn}
        hasOpenedSets={!!(gameState.openedSets && gameState.openedSets.length > 0)}
        okeyInfo={gameState.okeyInfo}
        selectedTileForPlacement={selectedTileForPlacement}
        deckDraggingTile={deckDraggingTile}
        deckDropSlotRef={deckDropSlotRef}
        onTileSelect={toggleTileSelection}
        onTileDiscard={handleDiscardTile}
        onTilePlacement={handleSelectTileForPlacement}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onSlotDragOver={handleSlotDragOver}
        onSlotDragLeave={handleSlotDragLeave}
        onSlotDrop={handleSlotDrop}
        onIstekaDragOver={handleIstekaDragOver}
        onIstekaDragLeave={handleIstekaDragLeave}
        onIstekaDrop={handleIstekaDrop}
        onSortByPairs={sortByPairs}
        onSortBySeries={sortBySeries}
      />

      {/* Flying Tile Animation */}
      {flyingTile && (
        <div className="draw-animation-container">
          <div
            className={`flying-tile ${flyingTile.tile.isFakeOkey ? 'fake-okey' : TILE_COLORS[flyingTile.tile.color!] || ''}`}
            style={{
              left: flyingTile.startX,
              top: flyingTile.startY,
              '--fly-end-x': '0px',
              '--fly-end-y': '300px',
              '--fly-mid-x': '-50px',
              '--fly-mid-y': '150px',
            } as React.CSSProperties}
          >
            {!flyingTile.tile.isFakeOkey && (
              <span className="tile-number">{flyingTile.tile.number}</span>
            )}
          </div>
        </div>
      )}

      {/* Deck Dragging Tile */}
      {deckDraggingTile && deckDragPos && (
        <div
          className={`deck-dragging-tile ${deckDraggingTile.isFakeOkey ? 'fake-okey' : TILE_COLORS[deckDraggingTile.color!] || ''}`}
          style={{
            position: 'fixed',
            left: deckDragPos.x,
            top: deckDragPos.y,
            zIndex: 10000,
            pointerEvents: 'none',
          }}
        >
          {!deckDraggingTile.isFakeOkey && (
            <span className="tile-number">{deckDraggingTile.number}</span>
          )}
        </div>
      )}
    </div>
  );
}

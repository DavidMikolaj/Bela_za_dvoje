import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { localGameApi, type LocalMatchSnapshot, type Player, type PlayerGameView, type Suit } from "./game-api";
import { sortCardsForDisplay } from "./card-sorting";
import { contractStatusMessage, emptyHandStatus, getNewTrickCardIds, getTrickCardsToDisplay, shouldRenderBiddingCards, shouldRenderRemainingPile, shouldRenderRoundSummary } from "./game-display";
import { PlayingCard } from "./components/PlayingCard";
import { getSuitIconAssetPath } from "./components/card-assets";
import { getNewDeclarationNotices, type DeclarationNotice } from "./declaration-notices";
import { createMultiplayerSocket, requestRoom, ROOM_SESSION_STORAGE_KEY, type MultiplayerGameState, type MultiplayerSocket, type PublicRoomState, type RoomAck, type RoomCredential, type RoomPlayer, type RoomStartNotice } from "./multiplayer-api";
import "./App.css";

function otherPlayer(player: Player): Player {
  return player === "player1" ? "player2" : "player1";
}

function SuitMark({ suit }: { readonly suit: Suit }) {
  return <span className="suit-mark" title={suit} aria-label={suit}>
    <img src={getSuitIconAssetPath(suit)} alt="" />{suit}
  </span>;
}

function PlayerArea({
  player,
  view,
  onPlayCard,
  actionsDisabled = false,
}: {
  readonly player: Player;
  readonly view: PlayerGameView;
  readonly onPlayCard: (cardId: string) => void;
  readonly actionsDisabled?: boolean;
}) {
  const isViewer = view.viewer === player;
  const hand = view.hands[player];
  const handStatus = emptyHandStatus(view.phase, hand.cardCount);
  const visibleCards = sortCardsForDisplay(hand.cards);
  const backCount = Math.max(0, hand.cardCount - visibleCards.length);
  const isDealer = view.dealer === player;
  const isTurn = (view.currentBidder === player && view.phase === "bidding") ||
    (view.currentPlayer === player && view.phase === "playing");
  const canInteract = isViewer && isTurn && view.phase === "playing" && !actionsDisabled;
  const legalCardIds = new Set(view.legalCardIds);
  const role = isViewer ? "JA" : "TI";

  return (
    <section className={`player-area perspective-player ${isViewer ? "viewer-area" : "opponent-area"}`} aria-label={`${role}: ${isViewer ? "vaše karte" : "protivnikove karte"}`}>
      <div className="player-heading">
        <span className="player-avatar" aria-hidden="true">{isViewer ? "J" : "T"}</span>
        <div className="player-name-block">
          <h2>{isViewer ? "Vi" : "Protivnik"}</h2>
          <p>{role}{isDealer && <span className="dealer-badge" title="Djelitelj">D</span>}</p>
        </div>
        {isTurn && <span className="turn-pill">Na potezu</span>}
      </div>
      <div className="hand-cards" aria-label={`${role}: ${visibleCards.length} vidljivih karata, ${backCount} skrivenih`}>
        {visibleCards.map((card) => (
          <PlayingCard
            key={card.id}
            card={card}
            onPlay={canInteract ? () => onPlayCard(card.id) : undefined}
            disabled={!canInteract || !legalCardIds.has(card.id)}
            legal={canInteract && legalCardIds.has(card.id)}
          />
        ))}
        {Array.from({ length: backCount }, (_, index) => <PlayingCard key={`back-${role}-${index}`} faceDown backLabel={`${role}, karta ${index + 1} licem prema dolje`} />)}
        {handStatus && <span className="empty-hand">{handStatus}</span>}
      </div>
      <p className="hand-caption">{isViewer ? (visibleCards.length ? `${visibleCards.length} karata u vašoj ruci` : "Vaša ruka") : `${hand.cardCount} karata protivnika`}</p>
    </section>
  );
}

function DeclarationNotifications({ view, matchId }: { readonly view: PlayerGameView; readonly matchId: string }) {
  const [queue, setQueue] = useState<readonly DeclarationNotice[]>([]);

  useEffect(() => {
    const storageKey = `bela.awarded-notices.v1:${matchId}`;
    let seen = new Set<string>();
    try {
      const stored: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
      if (Array.isArray(stored)) seen = new Set(stored.filter((id): id is string => typeof id === "string"));
    } catch { /* Notifications still work for this page view if storage is unavailable. */ }

    const fresh = getNewDeclarationNotices(view, seen);
    if (fresh.length) {
      fresh.forEach(({ id }) => seen.add(id));
      try { window.localStorage.setItem(storageKey, JSON.stringify([...seen])); } catch { /* Keep the current queue usable without storage. */ }
      setQueue((current) => [
        ...fresh.filter(({ kind }) => kind === "bela"),
        ...current,
        ...fresh.filter(({ kind }) => kind !== "bela"),
      ].slice(0, 6));
    }
  }, [matchId, view.roundNumber, view.awardedZvanja, view.belaAnnouncements]);

  const current = queue[0];
  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => setQueue((items) => items.slice(1)), 12000);
    return () => window.clearTimeout(timer);
  }, [current?.id]);

  if (!current) return null;
  const role = current.player === view.viewer ? "JA" : "TI";
  return <aside className="award-notice" aria-live="polite" aria-label="Obavijest o zvanju">
    <button type="button" className="award-notice-close" aria-label="Zatvori obavijest" onClick={() => setQueue((items) => items.slice(1))}>×</button>
    <p className="eyebrow">{current.kind === "bela" ? "BELA" : "OSVOJENA ZVANJA"}</p>
    <h2>{current.kind === "bela" ? `${role} je zvao Belu!` : `${role} je osvojio/la zvanja`}</h2>
    {current.kind === "bela" && <p className="bela-notice-points">{current.pointsAwarded ? "+20 bodova je dodijeljeno" : "20 bodova nakon što oba aduta budu odigrana"}</p>}
    <div className="award-notice-items">{current.items.map((item) => <article key={item.id}>
      <div><strong>{item.name}</strong><span>+{item.points}</span></div>
      <div className="award-notice-cards" aria-label={`Karte za ${item.name}`}>
        {item.cards.map((card) => <PlayingCard key={card.id} card={card} />)}
      </div>
    </article>)}</div>
  </aside>;
}

function App() {
  const developmentMode = import.meta.env.DEV && new URLSearchParams(window.location.search).get("dev") === "1";
  return developmentMode ? <LocalTestingApp /> : <MultiplayerApp />;
}

function MultiplayerApp() {
  const [socket, setSocket] = useState<MultiplayerSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [room, setRoom] = useState<PublicRoomState | null>(null);
  const [player, setPlayer] = useState<RoomPlayer | null>(null);
  const [roomCodeInput, setRoomCodeInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [gameState, setGameState] = useState<MultiplayerGameState | null>(null);

  useEffect(() => {
    const client = createMultiplayerSocket();
    let active = true;
    setSocket(client);

    const onConnect = () => {
      if (!active) return;
      setConnected(true);
      const sessionToken = window.localStorage.getItem(ROOM_SESSION_STORAGE_KEY);
      if (!sessionToken) return;
      const socketId = client.id;
      void requestRoom<RoomCredential>((ack) => client.emit("room:resume", { sessionToken }, ack)).then((response) => {
        if (!active || client.id !== socketId || window.localStorage.getItem(ROOM_SESSION_STORAGE_KEY) !== sessionToken) return;
        if (response.ok) {
          setRoom(response.data.room);
          setPlayer(response.data.player);
          setError(null);
        } else {
          if (response.error.code === "INVALID_SESSION") {
            window.localStorage.removeItem(ROOM_SESSION_STORAGE_KEY);
            setRoom(null);
            setPlayer(null);
            setGameState(null);
            setNotice(null);
          }
          setError(response.error.message);
        }
      });
    };
    const onDisconnect = () => { if (active) setConnected(false); };
    const onConnectError = () => {
      if (active) {
        setConnected(false);
        setError("Nije moguće povezati se s poslužiteljem. Veza će se pokušati uspostaviti ponovno.");
      }
    };
    const onRoomState = (state: PublicRoomState | { readonly roomCode: string; readonly closed: true; readonly reason: "creator-left" }) => {
      if (!active) return;
      if ("closed" in state) {
        window.localStorage.removeItem(ROOM_SESSION_STORAGE_KEY);
        setRoom(null);
        setPlayer(null);
        setGameState(null);
        setNotice("Kreator je zatvorio sobu. Možete stvoriti novu sobu ili se pridružiti drugoj.");
        return;
      }
      setRoom(state);
    };
    const onRoomStarted = ({ roomCode }: { readonly roomCode: string }) => {
      if (!active) return;
      setRoom((current) => current?.code === roomCode ? { ...current, status: "started" } : current);
    };
    const onGameState = (state: MultiplayerGameState) => {
      if (!active) return;
      setGameState(state);
      setRoom(state.room);
    };

    client.on("connect", onConnect);
    client.on("disconnect", onDisconnect);
    client.on("connect_error", onConnectError);
    client.on("room:state", onRoomState);
    client.on("room:started", onRoomStarted);
    client.on("game:state", onGameState);
    return () => {
      active = false;
      client.off("connect", onConnect);
      client.off("disconnect", onDisconnect);
      client.off("connect_error", onConnectError);
      client.off("room:state", onRoomState);
      client.off("room:started", onRoomStarted);
      client.off("game:state", onGameState);
      client.disconnect();
    };
  }, []);

  const request = async <T,>(send: (ack: (response: RoomAck<T>) => void) => void): Promise<T> => {
    if (!socket?.connected) throw new Error("Veza s poslužiteljem nije uspostavljena.");
    const response = await requestRoom(send);
    if (!response.ok) throw new Error(response.error.message);
    return response.data;
  };

  const perform = async (action: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try { await action(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Radnja u sobi nije uspjela."); }
    finally { setBusy(false); }
  };

  const acceptCredential = (credential: RoomCredential) => {
    setRoom(credential.room);
    setPlayer(credential.player);
    setNotice(null);
    try { window.localStorage.setItem(ROOM_SESSION_STORAGE_KEY, credential.sessionToken); }
    catch { setError("Soba je otvorena, ali preglednik ne može spremiti podatke za ponovno povezivanje."); }
  };

  const createRoom = () => perform(async () => {
    const credential = await request<RoomCredential>((ack) => socket!.emit("room:create", ack));
    acceptCredential(credential);
  });

  const joinRoom = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void perform(async () => {
      const credential = await request<RoomCredential>((ack) => socket!.emit("room:join", { roomCode: roomCodeInput }, ack));
      acceptCredential(credential);
    });
  };

  const leaveRoom = () => perform(async () => {
    await request((ack) => socket!.emit("room:leave", ack));
    window.localStorage.removeItem(ROOM_SESSION_STORAGE_KEY);
    setRoom(null);
    setPlayer(null);
    setGameState(null);
    setNotice("Napustili ste sobu.");
  });

  const startMatch = () => perform(async () => {
    const started = await request<RoomStartNotice & { readonly room: PublicRoomState }>((ack) => socket!.emit("room:start", ack));
    setRoom(started.room);
  });

  const sendBid = (suit: Suit | null) => perform(async () => {
    if (!gameState) return;
    await request((ack) => socket!.emit("game:bid", { matchId: gameState.matchId, suit }, ack));
  });
  const sendCard = (cardId: string, callBela: boolean) => perform(async () => {
    if (!gameState) return;
    await request((ack) => socket!.emit("game:play-card", { matchId: gameState.matchId, cardId, callBela }, ack));
  });
  const confirmRound = () => perform(async () => {
    if (!gameState) return;
    await request((ack) => socket!.emit("game:next-round", { matchId: gameState.matchId, roundNumber: gameState.view.roundNumber }, ack));
  });
  const confirmNewMatch = () => perform(async () => {
    if (!gameState) return;
    await request((ack) => socket!.emit("game:new-match", { matchId: gameState.matchId }, ack));
  });

  const copyRoomCode = () => {
    if (!room) return;
    if (!navigator.clipboard?.writeText) {
      setError("Kopiranje nije dostupno. Označite oznaku sobe i kopirajte je ručno.");
      return;
    }
    void navigator.clipboard.writeText(room.code)
      .then(() => setNotice("Oznaka sobe kopirana je u međuspremnik."))
      .catch(() => setError("Nije moguće kopirati oznaku. Označite je i kopirajte ručno."));
  };

  const startEnabled = connected && !busy && room?.status === "ready";

  return (
    <main className={`app-shell multiplayer-shell ${room?.status === "started" && gameState ? "has-match" : ""} ${gameState && shouldRenderRoundSummary(gameState.view) ? "round-finished" : ""}`}>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Bela za dvoje — početna stranica">
          <span className="brand-mark" aria-hidden="true">B</span>
          <span><strong>Bela za dvoje</strong><small>MAĐARICE · ZA DVOJE</small></span>
        </a>
        <div className="topbar-actions"><span className={`connection-status ${connected ? "is-connected" : ""}`}><span className="online-dot" />{connected ? "Povezano" : "Povezivanje…"}</span></div>
      </header>

      <div className={`page-content ${room?.status === "started" && gameState ? "game-screen" : "multiplayer-content"}`} id="top">
        {!room ? (
          <section className="multiplayer-home">
            <div className="welcome-icon" aria-hidden="true">BA</div>
            <p className="eyebrow">HRVATSKA BELA · ONLINE</p>
            <h1>Zaigrajte Belu udvoje</h1>
            <p className="multiplayer-intro">Stvorite privatnu sobu i pozovite drugog igrača oznakom sobe.</p>
            <div className="multiplayer-options">
              <article className="multiplayer-option">
                <span className="option-icon" aria-hidden="true">＋</span>
                <h2>Kreiraj sobu</h2>
                <p>Otvorite novu privatnu sobu kao Igrač 1.</p>
                <button className="button button-primary button-large" type="button" onClick={() => void createRoom()} disabled={!connected || busy}>Kreiraj sobu</button>
              </article>
              <article className="multiplayer-option">
                <span className="option-icon" aria-hidden="true">↗</span>
                <h2>Pridruži se sobi</h2>
                <p>Unesite oznaku koju vam je poslao drugi igrač.</p>
                <form className="join-room-form" onSubmit={joinRoom}>
                  <label htmlFor="room-code">Oznaka sobe</label>
                  <input id="room-code" name="roomCode" autoComplete="off" maxLength={12} value={roomCodeInput}
                    onChange={(event) => setRoomCodeInput(event.target.value.toUpperCase())} placeholder="Npr. K7M4XP" disabled={!connected || busy} />
                  <button className="button button-subtle button-large" type="submit" disabled={!connected || busy || !roomCodeInput.trim()}>Pridruži se sobi</button>
                </form>
              </article>
            </div>
            <p className="multiplayer-footnote">Sobe su privremene i zatvaraju se ponovnim pokretanjem poslužitelja.</p>
          </section>
        ) : room.status === "started" && gameState ? (
          <OnlineGameTable gameState={gameState} busy={busy} connected={connected} error={error} onBid={sendBid} onPlayCard={sendCard} onNextRound={confirmRound} onNewMatch={confirmNewMatch} onLeave={() => void leaveRoom()} />
        ) : (
          <section className="room-lobby">
            <p className="eyebrow">PRIVATNA SOBA · {room.status === "started" ? "PARTIJA ZAPOČELA" : "ČEKAONICA"}</p>
            <h1>{room.status === "started" ? "Partija je započela" : "Vaša soba"}</h1>
            <div className="room-code-card">
              <span>OZNAKA SOBE</span><strong aria-label={`Oznaka sobe ${room.code}`}>{room.code}</strong>
              <button className="button button-subtle" type="button" onClick={() => void copyRoomCode()}>Kopiraj oznaku</button>
            </div>
            <div className="room-player-slots">
              {(["player1", "player2"] as const).map((seat) => {
                const slot = room.players[seat];
                return <article className={`room-player-slot ${slot.connected ? "slot-connected" : ""}`} key={seat}>
                  <span className="player-avatar" aria-hidden="true">{seat === "player1" ? "1" : "2"}</span>
                  <div><strong>Igrač {seat === "player1" ? "1" : "2"}{player === seat ? " · Vi" : ""}</strong>
                    <p>{seat === "player1" ? "Kreator sobe" : slot.assigned ? "Pridruženi igrač" : "Slobodno mjesto"}</p></div>
                  <span className={`room-player-status ${slot.connected ? "" : "is-offline"}`}><i />{slot.connected ? "Povezan" : slot.assigned ? "Odspojen" : "Čeka se"}</span>
                </article>;
              })}
            </div>
            <div className="room-lobby-message" role="status">
              {room.status === "started" ? "Mrežna igra bit će dostupna u sljedećoj razvojnoj fazi." : room.status === "ready" ? "Oba su igrača povezana. Kreator može započeti partiju." : "Čeka se da se drugi igrač pridruži sobi."}
            </div>
            {room.status === "started" ? <div className="multiplayer-placeholder"><strong>Partija je spremna</strong><p>Ovdje će se prikazati mrežni stol u sljedećoj fazi.</p></div> : null}
            {error && <p className="multiplayer-error" role="alert">{error}</p>}
            {notice && <p className="multiplayer-notice" role="status">{notice}</p>}
            <div className="room-lobby-actions">
              {player === "player1" && <button className="button button-primary button-large" type="button" onClick={() => void startMatch()} disabled={!startEnabled}>Započni partiju</button>}
              <button className="button button-subtle button-large" type="button" onClick={() => void leaveRoom()} disabled={busy || !connected}>Napusti sobu</button>
            </div>
          </section>
        )}
        {!room && error && <p className="multiplayer-error" role="alert">{error}</p>}
        {!room && notice && <p className="multiplayer-notice" role="status">{notice}</p>}
      </div>
    </main>
  );
}

function OnlineGameTable({
  gameState,
  busy,
  connected,
  error,
  onBid,
  onPlayCard,
  onNextRound,
  onNewMatch,
  onLeave,
}: {
  readonly gameState: MultiplayerGameState;
  readonly busy: boolean;
  readonly connected: boolean;
  readonly error: string | null;
  readonly onBid: (suit: Suit | null) => void;
  readonly onPlayCard: (cardId: string, callBela: boolean) => void;
  readonly onNextRound: () => void;
  readonly onNewMatch: () => void;
  readonly onLeave: () => void;
}) {
  const { view, room, nextRoundReady, newMatchReady } = gameState;
  const [zvanjaPlayer, setZvanjaPlayer] = useState<Player | null>(null);
  const [pendingBelaCardId, setPendingBelaCardId] = useState<string | null>(null);
  const [flightOffsets, setFlightOffsets] = useState<Readonly<Record<string, { readonly x: number; readonly y: number }>>>({});
  const localCardOrigins = useRef(new Map<string, DOMRect>());
  const previousTrick = useRef<{ readonly key: string; readonly cardIds: ReadonlySet<string> } | null>(null);
  const opponent = otherPlayer(view.viewer);
  const canAct = connected && room.players[opponent].connected && !busy;
  const isRoundComplete = shouldRenderRoundSummary(view);
  const trickCardsToDisplay = getTrickCardsToDisplay(view);

  useLayoutEffect(() => {
    const trickKey = `${view.roundNumber}:${view.currentTrick.number}`;
    const previous = previousTrick.current;
    const currentCards = view.currentTrick.cards;
    if (previous?.key === trickKey) {
      const newCardIds = new Set(getNewTrickCardIds(previous.key, previous.cardIds, trickKey, currentCards));
      for (const { player, card } of currentCards) {
        if (!newCardIds.has(card.id)) continue;
        const destination = document.querySelector<HTMLElement>(`.table .played-card .playing-card[data-card-id="${card.id}"]`);
        const source = player === view.viewer
          ? localCardOrigins.current.get(card.id)
          : document.querySelector<HTMLElement>(".table .opponent-area .hand-cards")?.getBoundingClientRect();
        const target = destination?.getBoundingClientRect();
        if (!source || !target) continue;
        setFlightOffsets((current) => ({ ...current, [card.id]: {
          x: source.left + source.width / 2 - target.left - target.width / 2,
          y: source.top + source.height / 2 - target.top - target.height / 2,
        } }));
        window.setTimeout(() => setFlightOffsets((current) => {
          if (!(card.id in current)) return current;
          const next = { ...current };
          delete next[card.id];
          return next;
        }), 420);
        localCardOrigins.current.delete(card.id);
      }
    }
    previousTrick.current = { key: trickKey, cardIds: new Set(currentCards.map(({ card }) => card.id)) };
  }, [view.roundNumber, view.currentTrick.number, view.currentTrick.cards, view.viewer]);

  const captureLocalCardOrigin = (cardId: string) => {
    const cardElement = document.querySelector<HTMLElement>(`.table .viewer-area [data-card-id="${cardId}"]`);
    if (cardElement) localCardOrigins.current.set(cardId, cardElement.getBoundingClientRect());
  };

  return <>
    <DeclarationNotifications view={view} matchId={gameState.matchId} />
    <section className="match-heading">
      <div><p className="eyebrow">MREŽNA PARTIJA · DO 1001</p><h1>Runda {view.roundNumber}</h1></div>
      {view.bidding.selectedSuit && <div className="adut-banner" aria-label={`Adut je ${view.bidding.selectedSuit}`}><img src={getSuitIconAssetPath(view.bidding.selectedSuit)} alt="" /><div><small>ADUT</small><strong>{view.bidding.selectedSuit}</strong></div></div>}
      <div className="online-match-actions">
        <div className="online-alerts">
          {!connected && <p role="status">Veza je prekinuta. Partija će se nastaviti nakon ponovnog povezivanja.</p>}
          {connected && !room.players[opponent].connected && <p role="status">Protivnik je odspojen. Partija je pauzirana do ponovnog povezivanja.</p>}
          {error && <p role="alert">{error}</p>}
        </div>
        <button className="button button-subtle" type="button" onClick={onLeave} disabled={busy}>Napusti sobu</button>
      </div>
    </section>
    <section className="scoreboard perspective-scoreboard" aria-label="Rezultat partije i runde">
      {([view.viewer, opponent] as const).map((player) => {
        const self = player === view.viewer;
        const award = view.zvanjaPointsAwarded[player];
        return <div className={`score-perspective ${self ? "score-self" : "score-opponent"}`} key={player}>
          <div className="score-player-label"><strong>{self ? "JA" : "TI"}</strong>{view.dealer === player && <span className="dealer-badge" title="Djelitelj">D</span>}</div>
          <div className="score-numbers"><span className="score-total">{view.matchScores[player]}<small>UKUPNO</small></span><span className="score-round">{view.trickPoints[player]}<small>RUNDA</small></span>
            <button className="declaration-bonus" type="button" onClick={() => setZvanjaPlayer(player)} aria-haspopup="dialog" aria-label={`Prikaži zvanja za ${self ? "JA" : "TI"}: ukupno ${award} bodova`}>+{award} zvanja</button>
          </div>
        </div>;
      })}
    </section>
    <section className={`table ${isRoundComplete ? "round-complete-table" : ""}`} aria-label="Stol za Belu">
      <div className="felt-grain" aria-hidden="true" />
      <PlayerArea player={opponent} view={view} onPlayCard={() => undefined} />
      <div className={`table-center ${isRoundComplete ? "round-summary-center" : shouldRenderRemainingPile(view) ? "playing-center" : "bidding-center"}`}>
        <div className="table-rule" />
        {shouldRenderBiddingCards(view) && <div className="center-cards">
          <div className="deck-stack" aria-label={`Preostali špil: ${view.faceDownStackCount} karata`}><PlayingCard faceDown backLabel="Preostali špil, licem prema dolje" /><span className="deck-count">{view.faceDownStackCount}<small>KARATA</small></span></div>
          <div className="upcard-wrap"><span className="center-label">OTVORENA KARTA</span><PlayingCard key={view.faceUpCard.id} card={view.faceUpCard} /></div>
        </div>}
        {shouldRenderRemainingPile(view) && <div className="table-pile" aria-label={`Preostali špil i otvorena karta: ${view.faceDownStackCount} karata u špilu`}>
          <div className="table-pile-deck"><PlayingCard faceDown backLabel="Preostali špil, licem prema dolje" /><span>{view.faceDownStackCount}</span></div>
          <div className="table-pile-upcard"><span>OTVORENA</span><PlayingCard key={view.faceUpCard.id} card={view.faceUpCard} /></div>
        </div>}
        {trickCardsToDisplay.length > 0 && <div className="trick-display" aria-live="polite">
          <div className="trick-cards">{trickCardsToDisplay.map(({ player, card }, index) => {
            const offset = flightOffsets[card.id];
            const flightStyle = offset ? { "--play-x": `${offset.x}px`, "--play-y": `${offset.y}px` } as CSSProperties : undefined;
            const placement = index === 0 ? "played-card-first" : "played-card-second";
            return <div className={`played-card ${placement} ${offset ? "card-in-flight" : ""}`} key={`${view.currentTrick.number}-${player}`}><PlayingCard card={card} style={flightStyle} /></div>;
          })}</div>
        </div>}
        <div className="table-rule" />
        {(view.phase === "bidding" || view.phase === "test-round-ended" || isRoundComplete) && <div className="bidding-panel" aria-live="polite">
          {view.phase === "bidding" && <><p className="eyebrow">ODABIR ADUTA · POTEZ {view.bidding.turn}</p><h2>{view.currentBidder === view.viewer ? "Odaberite adut" : "Čeka se protivnikov odabir"}</h2>
            {view.currentBidder === view.viewer && <div className="bid-actions">{view.allowedBids.map((bid) => bid === null ? <button className="button button-pass" key="pass" onClick={() => onBid(null)} disabled={!canAct}>Dalje</button> : <button className="button button-suit" key={bid} onClick={() => onBid(bid)} disabled={!canAct}>Zovi <SuitMark suit={bid} /></button>)}</div>}
          </>}
          {view.phase === "test-round-ended" && <><p className="eyebrow">PROBNA RUNDA PREKINUTA</p><h2>Runda nije odigrana do kraja</h2></>}
          {isRoundComplete && <><h2>Runda je završena</h2>{view.roundScore && <RoundResult view={view} />}{view.matchWinner && <div className="match-result"><h3 className="match-winner">{view.matchWinner === view.viewer ? "Pobijedili ste" : "Protivnik je pobijedio"} u partiji!</h3><p className="match-final-score">Konačni rezultat · JA {view.matchScores[view.viewer]} : TI {view.matchScores[opponent]}</p></div>}</>}
        </div>}
      </div>
      <PlayerArea player={view.viewer} view={view} actionsDisabled={!canAct} onPlayCard={(cardId) => {
        captureLocalCardOrigin(cardId);
        if (view.belaAnnouncementCardIds.includes(cardId)) setPendingBelaCardId(cardId);
        else onPlayCard(cardId, false);
      }} />
    </section>
    {zvanjaPlayer && <ZvanjaDialog view={view} player={zvanjaPlayer} onClose={() => setZvanjaPlayer(null)} />}
    {pendingBelaCardId && view.hands[view.viewer].cards.find(({ id }) => id === pendingBelaCardId) && <BelaCallDialog card={view.hands[view.viewer].cards.find(({ id }) => id === pendingBelaCardId)!} onChoose={(callBela) => { const cardId = pendingBelaCardId; setPendingBelaCardId(null); onPlayCard(cardId, callBela); }} onCancel={() => setPendingBelaCardId(null)} />}
    {isRoundComplete && !view.matchWinner && <section className="controls-row"><div className="handoff-copy"><span className="handoff-icon" aria-hidden="true">●</span><div><strong>{nextRoundReady[view.viewer] ? "Potvrđeno" : "Potrebna je potvrda oba igrača"}</strong><p>{nextRoundReady[opponent] ? "Protivnik je spreman za sljedeću rundu." : "Čeka se potvrda protivnika."}</p></div></div><button className="button button-primary" type="button" onClick={onNextRound} disabled={!canAct || nextRoundReady[view.viewer]}>Započni sljedeću rundu <span aria-hidden="true">→</span></button></section>}
    {view.matchWinner && !view.awaitingTrickAcknowledgement && <section className="controls-row new-match-controls" aria-label="Nova partija">
      <div className="handoff-copy"><span className="handoff-icon" aria-hidden="true">★</span><div><strong>{newMatchReady[view.viewer] ? "Spreman za novu partiju" : "Potvrdite želite li novu partiju"}</strong><p>{newMatchReady[opponent] ? "Protivnik je spreman." : "Čeka se potvrda protivnika."}</p></div></div>
      <button className="button button-primary" type="button" onClick={onNewMatch} disabled={!canAct || newMatchReady[view.viewer]}>{newMatchReady[view.viewer] ? "Čeka se protivnik" : "Nova partija"}</button>
    </section>}
  </>;
}

function LocalTestingApp() {
  const [snapshot, setSnapshot] = useState<LocalMatchSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zvanjaPlayer, setZvanjaPlayer] = useState<Player | null>(null);
  const [pendingBelaCardId, setPendingBelaCardId] = useState<string | null>(null);
  const developmentMode = true;

  useEffect(() => {
    let active = true;
    localGameApi.getMatch()
      .then((match) => { if (active) setSnapshot(match); })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Nije moguće učitati partiju.");
      });
    return () => { active = false; };
  }, []);

  const match = snapshot?.matchExists ? snapshot : null;
  const view = match?.view ?? null;
  const trickCardsToDisplay = view ? getTrickCardsToDisplay(view) : [];

  useEffect(() => {
    if (!match || !view?.awaitingTrickAcknowledgement || match.trickTransitionAt === null) return;
    let active = true;
    const timer = window.setTimeout(() => {
      // Hide the old hand while the server changes the active player after the result display.
      setSnapshot((current) => {
        if (!current?.matchExists) return current;
        const player = current.view.viewer;
        const oldHand = current.view.hands[player];
        const hiddenHand = { cards: [], cardCount: oldHand.cardCount, hiddenCardCount: oldHand.cardCount };
        return {
          ...current,
          view: {
            ...current.view,
            hands: { ...current.view.hands, [player]: hiddenHand },
            legalCardIds: [],
          },
        };
      });
      localGameApi.getMatch().then((latest) => {
        if (!active) return;
        setSnapshot(latest);
        if (latest.matchExists && latest.view.awaitingTrickAcknowledgement && latest.trickTransitionAt !== null && latest.trickTransitionAt <= Date.now()) {
          window.setTimeout(() => { void localGameApi.getMatch().then((retry) => { if (active) setSnapshot(retry); }); }, 100);
        }
      }).catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Nije moguće osvježiti stanje štiha.");
      });
    }, Math.max(0, match.trickTransitionAt - Date.now() + 60));
    return () => { active = false; window.clearTimeout(timer); };
  }, [match?.trickTransitionAt, view?.awaitingTrickAcknowledgement]);

  const runAction = async (action: () => Promise<LocalMatchSnapshot>) => {
    setError(null);
    // A hot-seat handoff never leaves the previous private hand on screen during the request.
    setSnapshot(null);
    setBusy(true);
    try {
      setSnapshot(await action());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Radnja u igri nije uspjela.");
      try { setSnapshot(await localGameApi.getMatch()); } catch { /* Keep private cards hidden if refresh fails. */ }
    } finally {
      setBusy(false);
    }
  };

  const isEnded = view?.phase === "test-round-ended" ||
    (view?.phase === "round-complete" && !view.awaitingTrickAcknowledgement);
  const allowedBids = view?.allowedBids ?? [];

  return (
    <main className={`app-shell ${match ? "has-match" : ""} ${view && shouldRenderRoundSummary(view) ? "round-finished" : ""}`}>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Bela za dvoje – početna stranica">
          <span className="brand-mark" aria-hidden="true">B</span>
          <span><strong>Bela za dvoje</strong><small>MAĐARICE · ZA DVOJE</small></span>
        </a>
        <div className="topbar-actions">
          {match && <span className="hotseat-tag"><span className="online-dot" /> Lokalni stol</span>}
          <button className="button button-subtle" onClick={() => void runAction(localGameApi.newMatch)} disabled={busy}>Nova partija</button>
        </div>
      </header>

      <div className={`page-content ${match ? "game-screen" : ""}`} id="top">
        {error && <div className="error-banner" role="alert"><span>{error}</span><button className="text-button" onClick={() => void runAction(localGameApi.getMatch)} disabled={busy}>Pokušaj ponovno</button></div>}

        {!match && !busy && (
          <section className="welcome-card">
            <div className="welcome-icon" aria-hidden="true">BA</div>
            <p className="eyebrow">HRVATSKA BELA · MAĐARICE</p>
            <h1>Vaš stol je spreman.</h1>
            <p>Poslužitelj će promiješati i podijeliti karte. Vaš preglednik prikazuje samo vašu ruku.</p>
            <button className="button button-primary button-large" onClick={() => void runAction(localGameApi.newMatch)} disabled={busy}>Nova partija <span aria-hidden="true">→</span></button>
          </section>
        )}

        {match && view && (
          <>
            <DeclarationNotifications view={view} matchId={match.matchId} />
            <section className="match-heading">
              <div><p className="eyebrow">PARTIJA · DO 1001</p><h1>Runda {view.roundNumber}</h1></div>
              {view.bidding.selectedSuit && <div className="adut-banner" aria-label={`Adut je ${view.bidding.selectedSuit}`}>
                <img src={getSuitIconAssetPath(view.bidding.selectedSuit)} alt="" /><div><small>ADUT</small><strong>{view.bidding.selectedSuit}</strong></div>
              </div>}
            </section>

            <section className="scoreboard perspective-scoreboard" aria-label="Rezultat partije i runde">
              {([view.viewer, otherPlayer(view.viewer)] as const).map((player) => {
                const self = player === view.viewer;
                const award = view.zvanjaPointsAwarded[player];
                return <div className={`score-perspective ${self ? "score-self" : "score-opponent"}`} key={player}>
                  <div className="score-player-label"><strong>{self ? "JA" : "TI"}</strong>{view.dealer === player && <span className="dealer-badge" title="Djelitelj">D</span>}</div>
                  <div className="score-numbers"><span className="score-total">{view.matchScores[player]}<small>UKUPNO</small></span><span className="score-round">{view.trickPoints[player]}<small>RUNDA</small></span>
                    <button className="declaration-bonus" type="button" onClick={() => setZvanjaPlayer(player)} aria-haspopup="dialog" aria-label={`Prikaži zvanja za ${self ? "JA" : "TI"}: ukupno ${award} bodova`}>+{award} zvanja</button>
                  </div>
                </div>;
              })}
            </section>

              <section className={`table ${shouldRenderRoundSummary(view) ? "round-complete-table" : ""}`} aria-label="Stol za Belu">
              <div className="felt-grain" aria-hidden="true" />
              <PlayerArea player={otherPlayer(view.viewer)} view={view} onPlayCard={() => undefined} />

              <div className={`table-center ${shouldRenderRoundSummary(view) ? "round-summary-center" : shouldRenderRemainingPile(view) ? "playing-center" : "bidding-center"}`}>
                <div className="table-rule" />
                {shouldRenderBiddingCards(view) && <div className="center-cards">
                  <div className="deck-stack" aria-label={`Preostali špil: ${view.faceDownStackCount} karata`}>
                    <PlayingCard faceDown backLabel="Preostali špil, licem prema dolje" />
                    <span className="deck-count">{view.faceDownStackCount}<small>KARATA</small></span>
                  </div>
                  <div className="upcard-wrap"><span className="center-label">OTVORENA KARTA</span><PlayingCard key={view.faceUpCard.id} card={view.faceUpCard} /></div>
                </div>}
                {shouldRenderRemainingPile(view) && <div className="table-pile" aria-label={`Preostali špil i otvorena karta: ${view.faceDownStackCount} karata u špilu`}>
                  <div className="table-pile-deck"><PlayingCard faceDown backLabel="Preostali špil, licem prema dolje" /><span>{view.faceDownStackCount}</span></div>
                  <div className="table-pile-upcard"><span>OTVORENA</span><PlayingCard key={view.faceUpCard.id} card={view.faceUpCard} /></div>
                </div>}

                {trickCardsToDisplay.length > 0 && <div className="trick-display" aria-live="polite">
                  <div className="trick-cards">
                    {trickCardsToDisplay.map(({ player, card }, index) => <div className={`played-card ${index === 0 ? "played-card-first" : "played-card-second"}`} key={`${view.currentTrick.number}-${player}`}>
                      <PlayingCard card={card} />
                    </div>)}
                  </div>
                </div>}
                <div className="table-rule" />
                {(view.phase === "bidding" || view.phase === "test-round-ended" || shouldRenderRoundSummary(view)) && <div className="bidding-panel" aria-live="polite">
                  {view.phase === "bidding" && <>
                    <p className="eyebrow">ODABIR ADUTA · POTEZ {view.bidding.turn}</p>
                    <h2>{match.activePlayer === view.currentBidder ? "Odaberite adut" : `Čeka se ${view.currentBidder === view.viewer ? "vaš" : "protivnikov"} odabir`}</h2>
                    {allowedBids.length > 0 ? <div className="bid-actions">{allowedBids.map((bid) => bid === null
                      ? <button className="button button-pass" key="pass" onClick={() => void runAction(() => localGameApi.submitBid(null))} disabled={busy}>Dalje</button>
                      : <button className="button button-suit" key={bid} onClick={() => void runAction(() => localGameApi.submitBid(bid))} disabled={busy}>Zovi <SuitMark suit={bid} /></button>)}</div>
                      : <p className="small-note">U razvojnom načinu predajte potez drugom igraču.</p>}
                  </>}
                  {view.phase === "test-round-ended" && <><p className="eyebrow">RAZVOJNA RUNDA PREKINUTA</p><h2>Runda nije odigrana do kraja</h2></>}
                  {shouldRenderRoundSummary(view) && <>
                    <h2>Runda je završena</h2>
                    {view.roundScore && <RoundResult view={view} />}
                    {view.matchWinner && <div className="match-result"><h3 className="match-winner">{view.matchWinner === view.viewer ? "Pobijedili ste" : "Protivnik je pobijedio"} u partiji!</h3><p className="match-final-score">Konačni rezultat · JA {view.matchScores[view.viewer]} : TI {view.matchScores[otherPlayer(view.viewer)]}</p></div>}
                  </>}
                </div>}
              </div>

              <PlayerArea player={view.viewer} view={view} onPlayCard={(cardId) => {
                if (view.belaAnnouncementCardIds.includes(cardId)) setPendingBelaCardId(cardId);
                else void runAction(() => localGameApi.playCard(cardId, false));
              }} />
            </section>
            {zvanjaPlayer && <ZvanjaDialog view={view} player={zvanjaPlayer} onClose={() => setZvanjaPlayer(null)} />}
            {pendingBelaCardId && view.hands[view.viewer].cards.find(({ id }) => id === pendingBelaCardId) && <BelaCallDialog
              card={view.hands[view.viewer].cards.find(({ id }) => id === pendingBelaCardId)!}
              onChoose={(callBela) => {
                const cardId = pendingBelaCardId;
                setPendingBelaCardId(null);
                void runAction(() => localGameApi.playCard(cardId, callBela));
              }}
              onCancel={() => setPendingBelaCardId(null)}
            />}

            <section className={`controls-row ${developmentMode ? "dev-controls" : ""}`} aria-label={developmentMode ? "Razvojne kontrole" : "Kontrole partije"}>
              <div className="handoff-copy"><span className="handoff-icon" aria-hidden="true">{view.currentPlayer === view.viewer ? "●" : "◉"}</span><div><strong>{view.currentPlayer === view.viewer ? "Vaš red za igru" : view.phase === "bidding" && view.currentBidder === view.viewer ? "Vaš red za adut" : "Čeka se protivnik"}</strong><p>{view.phase === "playing" ? "Pravila poteza provjerava poslužitelj." : phaseLabel(view.phase)}</p></div></div>
              <div className="control-buttons">
                {developmentMode && view.phase !== "trick-complete" && !view.awaitingTrickAcknowledgement && <button className="button button-subtle" onClick={() => void runAction(localGameApi.switchPlayer)} disabled={busy}>Predaj uređaj</button>}
                {isEnded && !view.matchWinner && <button className="button button-primary" onClick={() => void runAction(localGameApi.startNextRound)} disabled={busy}>Započni sljedeću rundu <span aria-hidden="true">→</span></button>}
                {developmentMode && (view.phase === "bidding" || view.phase === "playing") && <button className="button button-danger-quiet" onClick={() => void runAction(localGameApi.endTestRound)} disabled={busy}>Prekini probnu rundu</button>}
              </div>
            </section>
            {developmentMode && <p className="dev-disclaimer">Lokalni hot-seat način razvoja · pristup putem ?dev=1</p>}
          </>
        )}
      </div>
    </main>
  );
}

function RoundResult({ view }: { readonly view: PlayerGameView }) {
  const score = view.roundScore!;
  const stigljaWinner = score.stigljaBonus.player1 ? "player1" : score.stigljaBonus.player2 ? "player2" : null;
  const stigljaLoser = stigljaWinner && otherPlayer(stigljaWinner);
  const transferredDeclarations = stigljaLoser ? score.declarationPoints[stigljaLoser] : 0;
  const transferredBela = stigljaLoser ? score.belaPoints[stigljaLoser] : 0;
  const awardedPlayers = ([view.viewer, otherPlayer(view.viewer)] as const)
    .filter((player) => view.zvanjaPointsAwarded[player] > 0);
  return <div className="round-result" aria-label="Pregled bodova runde">
    <h3 className="round-winner">Pobjednik runde · {score.contractSucceeded ? (score.caller === view.viewer ? "JA" : "TI") : (score.caller === view.viewer ? "TI" : "JA")}</h3>
    <p className="contract-result">{contractStatusMessage(score.contractSucceeded, score.caller, view.viewer)}</p>
    <div className="round-player-points" aria-label="Osvojeni bodovi i ukupni rezultat">
      {([view.viewer, otherPlayer(view.viewer)] as const).map((player) => <article key={player}>
        <strong>{player === view.viewer ? "JA" : "TI"}</strong>
        <span>U rundi <b>{score.roundTotals[player]}</b></span>
        <span>Dodijeljeno <b>{score.matchPointsAwarded[player]}</b></span>
        <span>Partija <b>{view.matchScores[player]}</b></span>
      </article>)}
    </div>
    <p>Štihovi · JA {score.trickPoints[view.viewer]} · TI {score.trickPoints[otherPlayer(view.viewer)]}</p>
    <p>Zvanja zarađena · {awardedPlayers.length ? awardedPlayers.map((player) => `${player === view.viewer ? "JA" : "TI"} +${view.zvanjaPointsAwarded[player]}`).join(" · ") : "bez osvojenih zvanja"}</p>
    <p>Zadnji štih · JA {score.lastTrickBonus[view.viewer]} · TI {score.lastTrickBonus[otherPlayer(view.viewer)]}</p>
    <p>Štiglja · JA {score.stigljaBonus[view.viewer]} · TI {score.stigljaBonus[otherPlayer(view.viewer)]}</p>
    {!stigljaWinner && !score.contractSucceeded && <p>Zbroj prije prijenosa · JA {score.roundTotals[view.viewer]} · TI {score.roundTotals[otherPlayer(view.viewer)]}</p>}
    <p className="match-points-awarded">Bodovi dodani rezultatu partije · JA +{score.matchPointsAwarded[view.viewer]} · TI +{score.matchPointsAwarded[otherPlayer(view.viewer)]}</p>
    {stigljaWinner && <p className="contract-failure-note">
      Zbog štiglje igrač {stigljaWinner === view.viewer ? "JA" : "TI"} osvaja sve bodove runde.
      {transferredDeclarations > 0 && ` Preneseni bodovi iz protivnikovih zvanja · ${transferredDeclarations}.`}
      {transferredBela > 0 && ` Preneseni bodovi iz protivnikove Bele · ${transferredBela}.`}
    </p>}
    {!stigljaWinner && !score.contractSucceeded && <p className="contract-failure-note">Protivnik preuzima sve bodove runde, uključujući zvanja i Belu.</p>}
    <div className="round-zvanja-details"><h4>Osvojena zvanja u ovoj rundi</h4>
      {([view.viewer, otherPlayer(view.viewer)] as const).map((player) => <ZvanjaList key={player} view={view} player={player} />)}
      {awardedPlayers.length === 0 && <p>Nema osvojenih zvanja.</p>}
    </div>
  </div>;
}

function ZvanjaDialog({ view, player, onClose }: { readonly view: PlayerGameView; readonly player: Player; readonly onClose: () => void }) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const role = player === view.viewer ? "JA" : "TI";
  return <div className="zvanja-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="zvanja-dialog" role="dialog" aria-modal="true" aria-labelledby="zvanja-dialog-title">
      <button className="zvanja-close" type="button" onClick={onClose} aria-label="Zatvori zvanja">×</button>
      <p className="eyebrow">RUNDA {view.roundNumber} · {role}</p>
      <h2 id="zvanja-dialog-title">Osvojena zvanja</h2>
      <ZvanjaList view={view} player={player} />
      {!view.awardedZvanja[player].length && <p className="zvanja-empty">Još nema osvojenih zvanja.</p>}
    </section>
  </div>;
}

function ZvanjaList({ view, player }: { readonly view: PlayerGameView; readonly player: Player }) {
  const items = view.awardedZvanja[player];
  const role = player === view.viewer ? "JA" : "TI";
  if (!items.length) return null;
  return <div className="zvanja-list" aria-label={`${role}: osvojena zvanja`}>
    {items.map((item) => <article className="zvanja-item" key={item.id}>
      <div className="zvanja-item-heading"><strong>{item.name}</strong><span>+{item.points}</span></div>
      <p>{role} je osvojio/la · {item.kind === "bela" ? `adut ${view.bidding.selectedSuit}` : "zvanje"}</p>
      <div className="zvanja-cards" aria-label={`Karte za ${item.name}`}>
        {item.cards.map((card) => <PlayingCard key={card.id} card={card} />)}
      </div>
    </article>)}
  </div>;
}

function BelaCallDialog({ card, onChoose, onCancel }: { readonly card: PlayerGameView["hands"][Player]["cards"][number]; readonly onChoose: (callBela: boolean) => void; readonly onCancel: () => void }) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onCancel(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onCancel]);

  return <div className="zvanja-overlay bela-call-overlay">
    <section className="zvanja-dialog bela-call-dialog" role="dialog" aria-modal="true" aria-labelledby="bela-call-title">
      <p className="eyebrow">ODIGRAVANJE ADUTSKOG KRALJA ILI DAME</p>
      <h2 id="bela-call-title">Želite li zvati Belu?</h2>
      <div className="bela-call-card"><PlayingCard card={card} /></div>
      <p className="small-note">Belu možete zvati uz kralja ili damu aduta. Bodovi se dodjeljuju kada odigrate oba.</p>
      <div className="bela-call-actions">
        <button className="button button-primary" type="button" onClick={() => onChoose(true)}>Zovi Belu (+20)</button>
        <button className="button button-subtle" type="button" onClick={() => onChoose(false)}>Odigraj bez zvanja</button>
      </div>
      <button className="bela-call-cancel" type="button" onClick={onCancel}>Odustani i odaberi drugu kartu</button>
    </section>
  </div>;
}

function phaseLabel(phase: PlayerGameView["phase"]): string {
  switch (phase) {
    case "bidding": return "Odabir aduta";
    case "playing": return "Igranje karata";
    case "trick-complete": return "Prikaz ishoda štiha";
    case "round-complete": return "Runda završena";
    case "test-round-ended": return "Probna runda prekinuta";
  }
}

export default App;

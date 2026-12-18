import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getDatabase,
  get,
  onChildAdded,
  onDisconnect,
  onValue,
  ref,
  remove,
  set,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const app = document.querySelector("#app");
const toast = document.querySelector("#toast");

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const HAND_SIZE = 10;

let cards;
let room = null;
let hostSessionId = null;
let isHost = false;
let selected = [];
let hasSubmitted = false;
let stateKey = "";
let toastTimer;
let db;
let roomCode = null;
let commandListener;
let presenceListener;
let stateListener;
let roomDisconnect;
let presenceDisconnect;

const sessionId =
  sessionStorage.getItem("cah-session-id") ??
  crypto.randomUUID();
sessionStorage.setItem("cah-session-id", sessionId);

const callbacks = new Map();
const ackListeners = new Map();

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function shuffle(items) {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [result[index], result[randomIndex]] = [
      result[randomIndex],
      result[index],
    ];
  }

  return result;
}

function forFirebase(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeCode() {
  let code = "";
  for (let index = 0; index < 4; index += 1) {
    code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
  }
  return code;
}

function cleanName(name) {
  const clean = name.trim().replace(/\s+/g, " ").slice(0, 18);
  if (!clean) throw new Error("Enter a name.");
  return clean;
}

class GameManager {
  constructor(cardData) {
    this.cards = cardData;
    this.rooms = new Map();
    this.sessionRooms = new Map();
  }

  createRoom(id, name, requestedCode) {
    const clean = cleanName(name);
    let code = requestedCode?.trim().toUpperCase() ?? makeCode();
    while (this.rooms.has(code)) code = makeCode();

    const roomData = {
      code,
      hostId: id,
      status: "lobby",
      roundNumber: 0,
      players: [
        { id, name: clean, score: 0, hand: [], connected: true },
      ],
      whiteDeck: [],
      blackDeck: [],
      discard: [],
    };
    this.rooms.set(code, roomData);
    this.sessionRooms.set(id, code);
    return code;
  }

  joinRoom(code, id, name) {
    const normalized = code.trim().toUpperCase();
    const roomData = this.rooms.get(normalized);
    if (!roomData) throw new Error("Room not found.");

    const existing = roomData.players.find((player) => player.id === id);
    if (existing) {
      existing.connected = true;
      this.sessionRooms.set(id, normalized);
      return normalized;
    }

    if (roomData.status !== "lobby") {
      throw new Error("That game has already started.");
    }

    if (roomData.players.length >= 10) {
      throw new Error("This room is full.");
    }
    const clean = cleanName(name);
    if (
      roomData.players.some(
        (player) => player.name.toLowerCase() === clean.toLowerCase(),
      )
    ) {
      throw new Error("That name is already taken.");
    }

    roomData.players.push({
      id,
      name: clean,
      score: 0,
      hand: [],
      connected: true,
    });
    this.sessionRooms.set(id, normalized);
    return normalized;
  }

  startGame(id) {
    const roomData = this.roomForSession(id);
    if (!roomData) throw new Error("You are not in a room.");
    if (roomData.hostId !== id) {
      throw new Error("Only the host can start the game.");
    }
    if (roomData.players.length < 3) {
      throw new Error("You need at least 3 players.");
    }
    if (roomData.status !== "lobby") {
      throw new Error("The game has already started.");
    }

    roomData.status = "playing";
    roomData.whiteDeck = shuffle(this.cards.white);
    roomData.blackDeck = shuffle(this.cards.black);
    roomData.discard = [];
    roomData.roundNumber = 1;
    roomData.players.forEach((player) => {
      player.score = 0;
      player.hand = [];
    });
    this.dealHands(roomData);
    this.createRound(roomData);
  }

  submitCards(id, selectedCards) {
    const roomData = this.roomForSession(id);
    if (!roomData?.round || roomData.round.phase !== "submitting") {
      throw new Error("Cards cannot be submitted right now.");
    }
    if (roomData.round.czarId === id) {
      throw new Error("The Card Czar cannot submit.");
    }
    if (
      roomData.round.submissions.some(
        (submission) => submission.playerId === id,
      )
    ) {
      throw new Error("You already submitted.");
    }
    if (selectedCards.length !== roomData.round.blackCard.pick) {
      throw new Error(
        `Choose exactly ${roomData.round.blackCard.pick} card(s).`,
      );
    }
    const player = roomData.players.find((item) => item.id === id);
    if (!player) throw new Error("Player not found.");
    if (selectedCards.some((card) => !player.hand.includes(card))) {
      throw new Error("One of those cards is not in your hand.");
    }

    player.hand = player.hand.filter(
      (card) => !selectedCards.includes(card),
    );
    roomData.round.submissions.push({
      playerId: id,
      cards: [...selectedCards],
    });

    const submitters = roomData.players.filter(
      (item) => item.id !== roomData.round.czarId,
    );
    if (roomData.round.submissions.length >= submitters.length) {
      roomData.round.phase = "judging";
    }
  }

  chooseWinner(id, submissionIndex) {
    const roomData = this.roomForSession(id);
    if (!roomData?.round || roomData.round.phase !== "judging") {
      throw new Error("There is no winning choice to make.");
    }
    if (roomData.round.czarId !== id) {
      throw new Error("Only the Card Czar can choose.");
    }
    const submission = roomData.round.submissions[submissionIndex];
    if (!submission) throw new Error("That submission does not exist.");

    roomData.round.phase = "complete";
    roomData.round.winnerId = submission.playerId;
    const winner = roomData.players.find(
      (player) => player.id === submission.playerId,
    );
    if (winner) winner.score += 1;
  }

  nextRound(id) {
    const roomData = this.roomForSession(id);
    if (!roomData) throw new Error("You are not in a room.");
    if (roomData.hostId !== id) {
      throw new Error("Only the host can continue.");
    }
    if (!roomData.round || roomData.round.phase !== "complete") {
      throw new Error("Finish the current round first.");
    }

    roomData.discard.push(
      ...roomData.round.submissions.flatMap(
        (submission) => submission.cards,
      ),
    );
    roomData.roundNumber += 1;
    this.dealHands(roomData);
    this.createRound(roomData);
  }

  leaveRoom(id) {
    const roomData = this.roomForSession(id);
    if (!roomData) return;
    const index = roomData.players.findIndex((player) => player.id === id);
    if (index === -1) return;
    const wasHost = roomData.hostId === id;
    roomData.players.splice(index, 1);
    this.sessionRooms.delete(id);
    if (roomData.players.length === 0) {
      this.rooms.delete(roomData.code);
      return;
    }
    if (wasHost) roomData.hostId = roomData.players[0].id;
    if (roomData.status === "playing") {
      this.cleanAfterPlayerLeaves(roomData, id);
    }
  }

  markDisconnected(id) {
    const roomData = this.roomForSession(id);
    const player = roomData?.players.find((item) => item.id === id);
    if (player) player.connected = false;
  }

  stateFor(id) {
    const roomData = this.roomForSession(id);
    if (!roomData) throw new Error("You are not in a room.");
    const player = roomData.players.find((item) => item.id === id);
    if (!player) throw new Error("Player not found.");
    const round = roomData.round;
    const isCzar = round?.czarId === id;
    const reveal =
      round?.phase === "judging" || round?.phase === "complete";
    const winnerSubmission = round?.winnerId
      ? round.submissions.find(
          (submission) => submission.playerId === round.winnerId,
        )
      : undefined;
    const winner = winnerSubmission
      ? roomData.players.find((item) => item.id === round.winnerId)
      : undefined;

    return {
      code: roomData.code,
      hostId: roomData.hostId,
      phase:
        roomData.status === "lobby"
          ? "lobby"
          : round?.phase ?? "submitting",
      round: roomData.roundNumber,
      players: roomData.players.map((item) => ({
        id: item.id,
        name: item.name,
        score: item.score,
        handSize: item.hand.length,
        isCzar: round?.czarId === item.id,
        connected: item.connected,
      })),
      blackCard: round?.blackCard,
      hand: player.hand,
      submissions: reveal
        ? round?.submissions.map((submission) => ({
            cards: submission.cards,
          })) ?? []
        : [],
      submittedCount: round?.submissions.length ?? 0,
      winner:
        round?.phase === "complete" && winner && winnerSubmission
          ? {
              playerId: winner.id,
              playerName: winner.name,
              cards: winnerSubmission.cards,
            }
          : undefined,
      isCzar,
      isHost: roomData.hostId === id,
      canStart:
        roomData.status === "lobby" && roomData.players.length >= 3,
    };
  }

  roomForSession(id) {
    const code = this.sessionRooms.get(id);
    return code ? this.rooms.get(code) : undefined;
  }

  dealHands(roomData) {
    roomData.players.forEach((player) => {
      while (player.hand.length < HAND_SIZE) {
        if (roomData.whiteDeck.length === 0) {
          roomData.whiteDeck = shuffle(roomData.discard);
          roomData.discard = [];
        }
        const card = roomData.whiteDeck.pop();
        if (card) player.hand.push(card);
      }
    });
  }

  createRound(roomData) {
    if (roomData.blackDeck.length === 0) {
      roomData.blackDeck = shuffle(this.cards.black);
    }
    const blackCard = roomData.blackDeck.pop();
    if (!blackCard) throw new Error("No prompt cards available.");

    const previousCzar = roomData.round?.czarId;
    const previousIndex = roomData.players.findIndex(
      (player) => player.id === previousCzar,
    );
    const czarIndex =
      previousIndex >= 0
        ? (previousIndex + 1) % roomData.players.length
        : 0;

    roomData.round = {
      czarId: roomData.players[czarIndex].id,
      blackCard,
      submissions: [],
      phase: "submitting",
    };
  }

  cleanAfterPlayerLeaves(roomData, removedId) {
    if (!roomData.round) return;
    roomData.round.submissions = roomData.round.submissions.filter(
      (submission) => submission.playerId !== removedId,
    );
    if (roomData.round.czarId === removedId) {
      roomData.round.czarId = roomData.players[0].id;
    }
    if (roomData.round.phase === "judging") {
      const submitters = roomData.players.filter(
        (player) => player.id !== roomData.round.czarId,
      );
      if (roomData.round.submissions.length < submitters.length) {
        roomData.round.phase = "submitting";
      }
    }
  }
}

let game;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 3500);
}

function setRoom(state) {
  const nextKey = `${state.round}:${state.phase}`;
  if (stateKey !== nextKey) {
    selected = [];
    hasSubmitted = false;
    stateKey = nextKey;
  }
  room = state;
  render();
}

function resetConnection() {
  commandListener?.();
  presenceListener?.();
  stateListener?.();
  commandListener = undefined;
  presenceListener = undefined;
  stateListener = undefined;
  roomDisconnect?.cancel();
  presenceDisconnect?.cancel();
  roomDisconnect = undefined;
  presenceDisconnect = undefined;

  if (isHost && roomCode) {
    remove(ref(db, `rooms/${roomCode}`));
  } else if (roomCode) {
    remove(ref(db, `rooms/${roomCode}/presence/${sessionId}`));
  }

  hostSessionId = null;
  isHost = false;
  callbacks.clear();
  ackListeners.forEach((unsubscribe) => unsubscribe());
  ackListeners.clear();
  room = null;
  roomCode = null;
  selected = [];
  hasSubmitted = false;
  stateKey = "";
  render();
}

async function reply(requestId, result) {
  if (!requestId) return;
  const callback = callbacks.get(requestId);
  if (callback) {
    callback(result);
    callbacks.delete(requestId);
    return;
  }
  await set(ref(db, `rooms/${roomCode}/acks/${requestId}`), result);
}

async function emitHostState() {
  if (!hostSessionId) return;
  const hostState = game.stateFor(hostSessionId);
  setRoom(hostState);
  const states = { [hostSessionId]: hostState };
  for (const player of game.roomForSession(hostSessionId).players) {
    if (player.id === hostSessionId) continue;
    try {
      states[player.id] = game.stateFor(player.id);
    } catch {
      // A player can disappear while the room is being updated.
    }
  }
  await set(ref(db, `rooms/${roomCode}/states`), forFirebase(states));
}

async function runHostCommand(packet) {
  const { event, args, requestId, sessionId: id } = packet;
  try {
    switch (event) {
      case "join-room":
        game.joinRoom(args[0], id, args[1]);
        break;
      case "start-game":
        game.startGame(id);
        break;
      case "submit-cards":
        game.submitCards(id, args[0]);
        break;
      case "choose-winner":
        game.chooseWinner(id, args[0]);
        break;
      case "next-round":
        game.nextRound(id);
        break;
      case "leave-room":
        if (id === hostSessionId) {
          await reply(requestId, { ok: true });
          resetConnection();
          return;
        }
        game.leaveRoom(id);
        break;
      default:
        throw new Error("Unknown game command.");
    }

    await emitHostState();
    await reply(requestId, { ok: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Something went wrong.";
    await reply(requestId, { ok: false, error: message });
  }
}

async function command(event, args = [], callback) {
  const requestId = callback ? crypto.randomUUID() : undefined;
  if (callback) callbacks.set(requestId, callback);
  const packet = {
    type: "command",
    requestId,
    event,
    args,
    sessionId,
  };

  if (isHost) {
    await runHostCommand(packet);
    return;
  }

  if (!roomCode) {
    callbacks.delete(requestId);
    callback?.({ ok: false, error: "Not connected to the room." });
    return;
  }

  if (requestId) {
    const ackRef = ref(db, `rooms/${roomCode}/acks/${requestId}`);
    let unsubscribe;
    unsubscribe = onValue(ackRef, (snapshot) => {
      if (!snapshot.exists()) return;
      const result = snapshot.val();
      callbacks.get(requestId)?.(result);
      callbacks.delete(requestId);
      unsubscribe();
      ackListeners.delete(requestId);
      remove(ackRef);
    });
    ackListeners.set(requestId, unsubscribe);
  }

  try {
    await set(ref(db, `rooms/${roomCode}/commands/${requestId ?? crypto.randomUUID()}`), packet);
  } catch (error) {
    callbacks.delete(requestId);
    ackListeners.get(requestId)?.();
    ackListeners.delete(requestId);
    callback?.({
      ok: false,
      error: error instanceof Error ? error.message : "Could not send command.",
    });
  }
}

async function startHost(name) {
  let attempts = 0;
  let code;
  do {
    attempts += 1;
    code = makeCode();
    const roomSnapshot = await get(ref(db, `rooms/${code}/hostId`));
    if (!roomSnapshot.exists()) break;
  } while (attempts < 5);

  if (attempts >= 5) {
    showToast("Could not create a unique room.");
    return;
  }

  roomCode = code;
  hostSessionId = sessionId;
  isHost = true;
  game.createRoom(sessionId, name, code);
  const roomRef = ref(db, `rooms/${code}`);
  roomDisconnect = onDisconnect(roomRef);
  roomDisconnect.remove();
  await set(ref(db, `rooms/${code}/hostId`), sessionId);
  await set(ref(db, `rooms/${code}/presence/${sessionId}`), true);
  commandListener = onChildAdded(
    ref(db, `rooms/${code}/commands`),
    async (snapshot) => {
      await runHostCommand(snapshot.val());
      await remove(snapshot.ref);
    },
  );
  presenceListener = onValue(
    ref(db, `rooms/${code}/presence`),
    async (snapshot) => {
      const presence = snapshot.val() ?? {};
      const roomData = game.roomForSession(hostSessionId);
      if (!roomData) return;
      let changed = false;
      roomData.players.forEach((player) => {
        const connected = presence[player.id] === true;
        if (player.connected !== connected) {
          player.connected = connected;
          changed = true;
        }
      });
      if (changed) await emitHostState();
    },
  );
  await emitHostState();
}

async function connectToHost(code, name) {
  try {
    const hostSnapshot = await get(ref(db, `rooms/${code}/hostId`));
    if (!hostSnapshot.exists()) {
      showToast("Room not found.");
      return;
    }

    roomCode = code;
    let joining = true;
    let hasReceivedState = false;
    stateListener = onValue(
      ref(db, `rooms/${code}/states/${sessionId}`),
      (snapshot) => {
        if (snapshot.exists()) {
          hasReceivedState = true;
          setRoom(snapshot.val());
        } else if (!joining && hasReceivedState) {
          showToast("The host has closed the room.");
          resetConnection();
        }
      },
    );

    const presenceRef = ref(db, `rooms/${code}/presence/${sessionId}`);
    await set(presenceRef, true);
    presenceDisconnect = onDisconnect(presenceRef);
    presenceDisconnect.remove();

    await command("join-room", [code, name], (result) => {
      if (!result.ok) {
        showToast(result.error || "Could not join the room.");
        resetConnection();
        return;
      }
      joining = false;
    });
  } catch (error) {
    showToast(error instanceof Error ? error.message : "Could not join the room.");
    resetConnection();
  }
}

function createRoom() {
  const name = document.querySelector("#name")?.value ?? "";
  try {
    cleanName(name);
  } catch (error) {
    showToast(error.message);
    return;
  }
  localStorage.setItem("cah-name", name);
  startHost(name).catch((error) => {
    showToast(error instanceof Error ? error.message : "Could not create the room.");
  });
}

function joinRoom() {
  const name = document.querySelector("#name")?.value ?? "";
  const code = document.querySelector("#join-code")?.value.trim().toUpperCase();
  try {
    cleanName(name);
  } catch (error) {
    showToast(error.message);
    return;
  }
  if (!code || code.length !== 4) {
    showToast("Enter a four-character room code.");
    return;
  }
  localStorage.setItem("cah-name", name);
  connectToHost(code, name);
}

function copyCode() {
  if (!room) return;
  navigator.clipboard?.writeText(room.code).then(
    () => showToast("Room code copied."),
    () => showToast(`Room code: ${room.code}`),
  );
}

function toggleCard(index) {
  if (!room?.blackCard) return;
  const card = room.hand[index];
  if (!card) return;
  if (selected.includes(card)) {
    selected = selected.filter((item) => item !== card);
  } else if (selected.length < room.blackCard.pick) {
    selected.push(card);
  }
  render();
}

function submitCards() {
  if (!room?.blackCard || selected.length !== room.blackCard.pick) return;
  command("submit-cards", [selected], (result) => {
    if (result.ok) {
      hasSubmitted = true;
      render();
    } else {
      showToast(result.error || "Could not submit cards.");
    }
  });
}

function renderLanding() {
  const name = localStorage.getItem("cah-name") ?? "";
  app.innerHTML = `
    <main class="landing">
      <div class="noise"></div>
      <section class="hero">
        <div class="eyebrow">THE PARTY GAME FOR HORRIBLE PEOPLE</div>
        <h1><span>CAH</span>REALFRFR</h1>
        <p>Fill in the blanks. Make your friends regret inviting you.<br />
          Free, online, and gloriously inappropriate.</p>
        <div class="entry-card">
          <label for="name">WHAT SHOULD WE CALL YOU?</label>
          <input id="name" maxlength="18" value="${escapeHTML(name)}"
            placeholder="Your name" autocomplete="nickname" />
          <button class="primary" data-action="create-room">CREATE A ROOM</button>
          <div class="divider"><span>OR JOIN ONE</span></div>
          <div class="join-row">
            <input id="join-code" maxlength="4" placeholder="ROOM CODE"
              aria-label="Room code" autocomplete="off" />
            <button data-action="join-room">JOIN</button>
          </div>
        </div>
        <div class="status online"><i></i> FIREBASE READY</div>
      </section>
    </main>
  `;
}

function renderLobby() {
  const players = room.players
    .map(
      (player, index) => `
        <div class="player-chip">
          <span>${index + 1}</span>
          <strong>${escapeHTML(player.name)}</strong>
          ${player.id === room.hostId ? "<small>HOST</small>" : ""}
        </div>
      `,
    )
    .join("");

  app.innerHTML = `
    <main class="shell lobby-shell">
      <header class="game-header">
        <div class="brand">CAHREALFRFR</div>
        <button class="text-button" data-action="leave-room">LEAVE ROOM</button>
      </header>
      <section class="lobby">
        <div class="lobby-code">
          <span>ROOM CODE</span>
          <button data-action="copy-code" title="Copy room code">
            ${escapeHTML(room.code)}
            <small>CLICK TO COPY</small>
          </button>
        </div>
        <h2>Gather your horrible friends</h2>
        <p>Share the room code. You need 3 or more players to start.</p>
        <div class="player-grid">${players}</div>
        ${
          room.isHost
            ? `<button class="primary start" data-action="start-game"
                ${room.canStart ? "" : "disabled"}>
                ${
                  room.canStart
                    ? "START THE GAME"
                    : `WAITING FOR PLAYERS (${room.players.length}/3)`
                }
              </button>`
            : '<div class="waiting-host">WAITING FOR THE HOST...</div>'
        }
      </section>
    </main>
  `;
}

function renderGame() {
  const submitters = room.players.filter(
    (player) => !player.isCzar,
  ).length;
  const playerRows = room.players
    .map(
      (player) => `
        <div class="score-player ${player.isCzar ? "czar" : ""}">
          <span class="avatar">${escapeHTML(player.name.charAt(0).toUpperCase())}</span>
          <div>
            <strong>${escapeHTML(player.name)}</strong>
            <small>${player.isCzar ? "CARD CZAR" : `${player.handSize} CARDS`}</small>
          </div>
          <b>${player.score}</b>
        </div>
      `,
    )
    .join("");

  let board = "";
  if (room.phase === "submitting" && room.isCzar) {
    board = `
      <div class="czar-wait">
        <div class="hourglass">◉</div>
        <h2>Judge the horrible answers.</h2>
        <p>Everyone else is choosing their cards. You’ll judge when they’re done.</p>
      </div>
    `;
  } else if (
    room.phase === "submitting" &&
    !room.isCzar &&
    !hasSubmitted
  ) {
    const hand = room.hand
      .map(
        (card, index) => `
          <button class="white-card ${
            selected.includes(card) ? "selected" : ""
          }" data-action="toggle-card" data-index="${index}">
            <span>${escapeHTML(card)}</span><small>CAH</small>
          </button>
        `,
      )
      .join("");
    board = `
      <div class="hand-zone">
        <div class="hand-title">
          <h2>Choose your card${room.blackCard.pick === 2 ? "s" : ""}</h2>
          <span>${selected.length}/${room.blackCard.pick}</span>
        </div>
        <div class="hand">${hand}</div>
        <button class="primary submit-button" data-action="submit-cards"
          ${selected.length === room.blackCard.pick ? "" : "disabled"}>
          SUBMIT ${selected.length}/${room.blackCard.pick}
        </button>
      </div>
    `;
  } else if (
    room.phase === "submitting" &&
    !room.isCzar &&
    hasSubmitted
  ) {
    board = `
      <div class="waiting-state">
        <div class="spinner"></div>
        <h2>Cards locked in.</h2>
        <p>Waiting for the other players...</p>
      </div>
    `;
  } else if (room.phase === "judging") {
    const submissions = room.submissions
      .map(
        (submission, index) => `
          <button class="submission" data-action="choose-winner"
            data-index="${index}" ${room.isCzar ? "" : "disabled"}>
            ${submission.cards
              .map((card) => `<span>${escapeHTML(card)}</span>`)
              .join("")}
            ${room.isCzar ? "<small>CHOOSE THIS ONE</small>" : ""}
          </button>
        `,
      )
      .join("");
    board = `
      <div class="submissions-zone">
        <h2>${room.isCzar ? "Choose the worst answer." : "The Czar is choosing."}</h2>
        <div class="submissions">${submissions}</div>
      </div>
    `;
  } else if (room.phase === "complete" && room.winner) {
    const cardsHTML = room.winner.cards
      .map(
        (card) =>
          `<div class="white-card winner-card">${escapeHTML(card)}</div>`,
      )
      .join("");
    board = `
      <div class="winner-zone">
        <div class="winner-label">THE WINNER</div>
        <h2>${escapeHTML(room.winner.playerName)}</h2>
        <div class="winning-cards">${cardsHTML}</div>
        ${
          room.isHost
            ? '<button class="primary" data-action="next-round">NEXT ROUND</button>'
            : "<p>Waiting for the host to continue...</p>"
        }
      </div>
    `;
  }

  app.innerHTML = `
    <main class="shell game-shell">
      <header class="game-header">
        <div class="brand">CAHREALFRFR</div>
        <div class="round-label">ROUND ${room.round}</div>
        <button class="text-button" data-action="leave-room">LEAVE</button>
      </header>
      <aside class="scoreboard">
        <div class="score-title">PLAYERS</div>
        ${playerRows}
        <div class="room-pin">ROOM <strong>${escapeHTML(room.code)}</strong></div>
      </aside>
      <section class="game-board">
        <div class="prompt-area">
          <div class="black-card">
            <div class="card-mark">CAH</div>
            <p>${escapeHTML(room.blackCard.text)}</p>
            <small>PICK ${room.blackCard.pick}</small>
          </div>
          <div class="round-status">
            ${
              room.isCzar
                ? '<span class="czar-badge">YOU ARE THE CARD CZAR</span>'
                : room.phase === "submitting"
                  ? `<span>${room.submittedCount}/${submitters} PLAYERS HAVE SUBMITTED</span>`
                  : room.phase === "judging"
                    ? "<span>THE CZAR IS CHOOSING</span>"
                    : "<span>ROUND COMPLETE</span>"
            }
          </div>
        </div>
        ${board}
      </section>
    </main>
  `;
}

function render() {
  if (!room) {
    renderLanding();
  } else if (room.phase === "lobby") {
    renderLobby();
  } else {
    renderGame();
  }
}

app.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const action = button.dataset.action;
  if (action === "create-room") createRoom();
  if (action === "join-room") joinRoom();
  if (action === "copy-code") copyCode();
  if (action === "leave-room") {
    command("leave-room", [], () => resetConnection());
  }
  if (action === "start-game") command("start-game");
  if (action === "toggle-card") toggleCard(Number(button.dataset.index));
  if (action === "submit-cards") submitCards();
  if (action === "choose-winner") {
    command("choose-winner", [Number(button.dataset.index)]);
  }
  if (action === "next-round") command("next-round");
});

app.addEventListener("input", (event) => {
  if (event.target.id === "name") {
    localStorage.setItem("cah-name", event.target.value);
  }
  if (event.target.id === "join-code") {
    event.target.value = event.target.value
      .toUpperCase()
      .replace(/[^A-Z2-9]/g, "");
  }
});

app.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  if (event.target.id === "name") createRoom();
  if (event.target.id === "join-code") joinRoom();
});

async function init() {
  try {
    const firebaseApp = initializeApp(firebaseConfig);
    db = getDatabase(firebaseApp);

    const response = await fetch(new URL("./cards.json", import.meta.url));
    if (!response.ok) throw new Error("Could not load the card deck.");
    cards = await response.json();
    game = new GameManager(cards);
    render();
  } catch (error) {
    app.innerHTML = `<main class="landing"><section class="hero">
      <h1>LOAD ERROR</h1><p>${escapeHTML(error.message)}</p>
    </section></main>`;
  }
}

init();

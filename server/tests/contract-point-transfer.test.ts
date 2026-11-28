import { describe, expect, it } from "vitest";
import { createDeck } from "../src/game/cards.js";
import { acknowledgeTrick, dealGame, getPlayerView, playCard } from "../src/game/game-engine.js";
import { getCardPointValue, settleRoundScore } from "../src/game/scoring.js";
import type { Card, Declaration, GameState, Rank } from "../src/game/types.js";

const card = (id: string, rank: Card["rank"]): Card => ({ id, rank, suit: "srce" });

describe("final-trick settlement", () => {
  it.each(["player1", "player2"] as const)("awards Player 1 the full round after a sweep with %s calling adut", (caller) => {
    const dealt = dealGame(createDeck());
    const declarationCard = card("player2-zvanje-7", "7");
    const declaration: Declaration = {
      kind: "sequence", points: 50,
      cards: [declarationCard, card("player2-zvanje-8", "8"), card("player2-zvanje-9", "9"), card("player2-zvanje-10", "10")],
      sequenceLength: 4, highestRank: "10", rank: null,
    };
    let state = {
      ...dealt,
      phase: "playing" as const,
      currentBidder: null,
      currentPlayer: "player1" as const,
      players: {
        player1: { initialCards: [card("last-trick-j", "J")], additionalCards: [] },
        player2: { initialCards: [card("last-trick-7", "7")], additionalCards: [] },
      },
      bidding: { turn: 1 as const, selectedSuit: "srce" as const, selectedBy: caller },
      tricksPlayed: 9,
      currentTrick: { number: 10, cards: [], ledSuit: null, winner: null },
      tricksWon: { player1: 9, player2: 0 },
      trickPoints: { player1: 97, player2: 0 },
      matchScores: { player1: 310, player2: 200 },
      declarationComparisonResult: {
        winner: "player2" as const,
        pointsAwarded: { player1: 0, player2: 50 },
        scoredByPlayer: { player1: [], player2: [declaration] },
      },
    };

    state = playCard(state, "player1", "last-trick-j");
    state = playCard(state, "player2", "last-trick-7");

    expect(state.roundScore?.contractSucceeded).toBe(caller === "player1");
    expect(state.roundScore?.declarationPoints).toEqual({ player1: 0, player2: 50 });
    expect(state.roundScore?.stigljaBonus).toEqual({ player1: 90, player2: 0 });
    expect(state.roundScore?.roundTotals).toEqual({ player1: 267, player2: 0 });
    expect(state.roundScore?.matchPointsAwarded).toEqual({ player1: 267, player2: 0 });
    expect(state.matchScores).toEqual({ player1: 577, player2: 200 });
    for (const viewer of ["player1", "player2"] as const) {
      const view = getPlayerView(state, viewer);
      expect(view.roundScore).toEqual(state.roundScore);
      expect(view.matchScores).toEqual(state.matchScores);
      expect(view.awardedZvanja.player2).toEqual([
        expect.objectContaining({ player: "player2", points: 50, cards: declaration.cards }),
      ]);
    }
  });
});

describe("štiglja point transfer", () => {
  it.each([50, 100])("awards the caller all points when the opponent earned a %i-point declaration", (points) => {
    const score = settleRoundScore({
      caller: "player1",
      trickPoints: { player1: 117, player2: 0 },
      declarationPoints: { player1: 0, player2: points },
      belaPoints: { player1: 0, player2: 0 },
      tricksWon: { player1: 10, player2: 0 },
      lastTrickWinner: "player1",
    });

    expect(score.roundTotals).toEqual({ player1: 217 + points, player2: 0 });
    expect(score.matchPointsAwarded).toEqual(score.roundTotals);
    expect(score.contractSucceeded).toBe(true);
    expect(score.stigljaBonus).toEqual({ player1: 90, player2: 0 });
    expect(score.declarationPoints).toEqual({ player1: 0, player2: points });
  });

  it.each([0, 50])("awards a player2 sweep with %i points in the winner's own declarations", (points) => {
    const score = settleRoundScore({
      caller: "player2",
      trickPoints: { player1: 0, player2: 108 },
      declarationPoints: { player1: 0, player2: points },
      belaPoints: { player1: 0, player2: 0 },
      tricksWon: { player1: 0, player2: 10 },
      lastTrickWinner: "player2",
    });
    expect(score.roundTotals).toEqual({ player1: 0, player2: 208 + points });
    expect(score.matchPointsAwarded).toEqual(score.roundTotals);
    expect(score.stigljaBonus).toEqual({ player1: 0, player2: 90 });
  });

  it("keeps the opponent's points when the successful caller takes nine tricks", () => {
    const score = settleRoundScore({
      caller: "player1",
      trickPoints: { player1: 96, player2: 12 },
      declarationPoints: { player1: 0, player2: 50 },
      belaPoints: { player1: 0, player2: 0 },
      tricksWon: { player1: 9, player2: 1 },
      lastTrickWinner: "player1",
    });
    expect(score.roundTotals).toEqual({ player1: 106, player2: 62 });
    expect(score.matchPointsAwarded).toEqual(score.roundTotals);
    expect(score.stigljaBonus).toEqual({ player1: 0, player2: 0 });
  });

  it.each([
    { winner: "player1", loser: "player2", dealer: "player1", nonDealer: "player2", belaOwner: "player1", adut: "srce" },
    { winner: "player2", loser: "player1", dealer: "player1", nonDealer: "player2", belaOwner: "player1", adut: "žir" },
    { winner: "player1", loser: "player2", dealer: "player2", nonDealer: "player1", belaOwner: "player2", adut: "srce" },
    { winner: "player2", loser: "player1", dealer: "player2", nonDealer: "player1", belaOwner: "player2", adut: "žir" },
  ] as const)("settles actual Bela for $belaOwner when $winner sweeps with $dealer dealing in $adut", ({ winner, loser, dealer, nonDealer, belaOwner, adut }) => {
    const deck = createDeck();
    const cards = (suit: Card["suit"], ranks: readonly Rank[]) =>
      ranks.map((rank) => deck.find((candidate) => candidate.suit === suit && candidate.rank === rank)!);
    const winnerHasBela = winner === belaOwner;
    const winningHand = [
      ...cards(adut, winnerHasBela ? ["J", "9", "K", "Q", "8", "7"] : ["J", "9", "A", "10", "8", "7"]),
      ...cards("tikva", ["A", "10", "K", "Q"]),
    ];
    const losingHand = [
      ...cards(adut, winnerHasBela ? ["A", "10"] : ["K", "Q"]),
      ...cards("zelje", ["7", "8", "9", "J"]),
      ...cards("tikva", ["J", "9", "8", "7"]),
    ];
    const playedCards = [...winningHand, ...losingHand];
    const unusedCards = deck.filter((candidate) => !playedCards.includes(candidate));
    const [faceUpCard, ...faceDownStack] = unusedCards;
    const stateBeforePlay = dealGame(deck);
    let state: GameState = {
      ...stateBeforePlay,
      dealer, nonDealer, faceUpCard: faceUpCard!, faceDownStack,
      phase: "playing",
      currentBidder: null,
      currentPlayer: winner,
      bidding: { turn: 1, selectedSuit: adut, selectedBy: winner },
      players: {
        ...stateBeforePlay.players,
        [winner]: { initialCards: winningHand.slice(0, 6), additionalCards: winningHand.slice(6) },
        [loser]: { initialCards: losingHand.slice(0, 6), additionalCards: losingHand.slice(6) },
      },
      matchScores: { player1: 310, player2: 200 },
    };

    for (const [index, lead] of winningHand.entries()) {
      const reply = losingHand[index]!;
      state = playCard(state, winner, lead.id, winnerHasBela && lead.suit === adut && lead.rank === "K");
      state = playCard(state, loser, reply.id, !winnerHasBela && reply.suit === adut && reply.rank === "K");
      expect(state.currentTrick.winner).toBe(winner);
      state = acknowledgeTrick(state);
    }

    const trickTotal = playedCards.reduce((sum, candidate) => sum + getCardPointValue(candidate, adut), 0);
    const expected = { [winner]: trickTotal + 10 + 20 + 90, [loser]: 0 };
    expect(unusedCards).toHaveLength(12);
    expect(state.roundScore).toMatchObject({
      contractSucceeded: true,
      trickPoints: { [winner]: trickTotal, [loser]: 0 },
      belaPoints: { [belaOwner]: 20 },
      lastTrickBonus: { [winner]: 10, [loser]: 0 },
      stigljaBonus: { [winner]: 90, [loser]: 0 },
      roundTotals: expected,
      matchPointsAwarded: expected,
    });
    const view = getPlayerView(state, loser);
    expect(view.awardedZvanja[belaOwner]).toEqual([expect.objectContaining({ kind: "bela", player: belaOwner, points: 20 })]);
    expect(view.matchScores).toEqual({
      [winner]: (winner === "player1" ? 310 : 200) + trickTotal + 120,
      [loser]: loser === "player1" ? 310 : 200,
    });
  });
});

// Ownership colours: you are blue, whoever you are fighting is red, whatever
// races are being played. Mirror matches would be unreadable otherwise.
const TEAMS = [
  { rgb: [0.02, 0.27, 1], hex: '#1e5bff' },
  { rgb: [1, 0.03, 0.03], hex: '#ff2020' },
  { rgb: [0.1, 0.9, 0.72], hex: '#1ce6b9' },
  { rgb: [0.42, 0.05, 0.62], hex: '#8a2be2' },
];

export function teamOf(ctx, ownerId) {
  if (ownerId === ctx.localPlayerId) return TEAMS[0];
  const others = Object.keys(ctx.players).map(Number).filter((id) => id !== ctx.localPlayerId);
  return TEAMS[1 + Math.max(0, others.indexOf(ownerId)) % (TEAMS.length - 1)];
}

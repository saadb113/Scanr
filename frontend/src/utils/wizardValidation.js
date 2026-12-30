// BOT-61: deploy-wizard validation rules, kept pure so they can be
// unit-tested and re-run in full at deploy time. Bounds mirror the backend
// route clamps (dca_routes/grid_routes) so the wizard cannot deploy anything
// the backend would reject or silently clamp into a different bot.

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

export function validateDcaConfig(dca = {}) {
  const errs = {};
  const base = num(dca.baseOrderSize);
  if (!(base > 0) || base > 1e8) errs.baseOrderSize = 'Base order must be greater than 0 and at most 100,000,000.';
  const maxSafety = num(dca.maxSafetyOrders);
  if (!(Number.isInteger(maxSafety) && maxSafety >= 0 && maxSafety <= 20)) {
    errs.maxSafetyOrders = 'Max safety orders must be 0 to 20.';
  }
  const safety = num(dca.safetyOrderSize);
  if (maxSafety > 0 && !(safety > 0)) errs.safetyOrderSize = 'First safety size must be greater than 0 while safety orders are enabled.';
  else if (!(safety >= 0) || safety > 1e8) errs.safetyOrderSize = 'First safety size must be between 0 and 100,000,000.';
  const sizeScale = num(dca.safetyOrderSizeScale);
  if (!(sizeScale >= 1 && sizeScale <= 20)) errs.safetyOrderSizeScale = 'Size scale must be 1 to 20.';
  const deviation = num(dca.priceDeviationPct);
  if (maxSafety > 0 && !(deviation > 0)) errs.priceDeviationPct = 'Price deviation % must be greater than 0 while safety orders are enabled.';
  else if (!(deviation >= 0 && deviation <= 90)) errs.priceDeviationPct = 'Price deviation must be between 0 and 90%.';
  const deviationScale = num(dca.priceDeviationScale);
  if (!(deviationScale >= 1 && deviationScale <= 20)) errs.priceDeviationScale = 'Deviation scale must be 1 to 20.';
  const tp = num(dca.takeProfitPct);
  if (!(tp > 0) || tp > 500) errs.takeProfitPct = 'Take profit must be greater than 0 and at most 500%.';
  const sl = num(dca.stopLossPct);
  if (!(sl >= 0 && sl <= 90)) errs.stopLossPct = 'Stop loss must be 0 (off) to 90%.';
  const cooldown = num(dca.cooldownAfterCloseMinutes);
  if (!(cooldown >= 0 && cooldown <= 10080)) errs.cooldownAfterCloseMinutes = 'Cooldown must be between 0 and 10,080 minutes (7 days).';
  if (dca.venue !== 'oanda') {
    const lev = num(dca.leverage);
    if (!(lev >= 1 && lev <= 125)) errs.leverage = 'Leverage must be between 1 and 125.';
  }
  return errs;
}

export function validateGridConfig(grid = {}) {
  const errs = {};
  const lower = num(grid.lowerPrice);
  const upper = num(grid.upperPrice);
  if (!(lower > 0)) errs.lowerPrice = 'Enter a lower price above 0.';
  if (!(upper > lower)) errs.upperPrice = 'Upper price must be above the lower price.';
  const count = num(grid.gridCount);
  if (!(Number.isInteger(count) && count >= 2 && count <= 200)) errs.gridCount = 'Grid levels must be 2 to 200.';
  const investment = num(grid.investmentAmount);
  if (!(investment > 0) || investment > 1e9) errs.investmentAmount = 'Investment amount must be greater than 0 and at most 1,000,000,000.';
  const lev = num(grid.leverage);
  if (!(lev >= 1 && lev <= 125)) errs.leverage = 'Leverage must be between 1 and 125.';
  return errs;
}

'use strict';
// Batch 8 DCA+GRID Medium/Likely regressions. Fakes/mocks only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const binance = require('../binance');
const gridRoutes = require('../grid_routes');
const spotGrid = require('../spotGrid');
const dcaBot = require('../dcaBot');
const brokerLib = require('../botBroker');
const { DcaBot, DcaDeal, BotLog, GridBot, DemoAccount } = require('../models');
const { normalizeEntryTriggerConfig } = require('../utils/dcaTrigger');

const FILTERS = { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 5 };
const clone = (v) => v == null ? v : JSON.parse(JSON.stringify(v));
function chain(value){ const p=Promise.resolve(value); const q={sort:()=>q,select:()=>q,limit:()=>q,lean:async()=>clone(value),then:(r,j)=>p.then(r,j),catch:(j)=>p.catch(j)}; return q; }

test('DCA-52: scientific-notation step/tick rounding', () => {
  assert.equal(binance.roundDownToStep(0.123456789, 1e-7), '0.1234567');
  assert.equal(binance.roundToTick(0.000123456, 1e-7), '0.0001235');
  assert.equal(binance.roundDownToStep(0.1234567, 5e-7), '0.1234565');
  assert.equal(binance.roundDownToStep(0.123456789, 2.5e-7), '0.12345675');
  assert.equal(binance.roundDownToStep(0.123456789, 1e-8), '0.12345678');
});

test('GRID-14/28/50: neutral maps to long; non-USDT spot and cross-venue symbols rejected', () => {
  const base = { symbol:'BTCUSDT', venue:'binance', exchangeAccount:'binance:mainnet', direction:'neutral', lowerPrice:90, upperPrice:110, gridCount:3, investmentAmount:300 };
  assert.equal(gridRoutes.parseConfig(base).direction, 'long');
  assert.throws(() => gridRoutes.parseConfig({ ...base, symbol:'EUR_USD' }), /not a Binance futures symbol/);
  assert.throws(() => gridRoutes.parseConfig({ ...base, symbol:'BTCUSDT', venue:'oanda', exchangeAccount:'oanda:live' }), /OANDA symbols/);
  assert.throws(() => gridRoutes.parseConfig({ ...base, symbol:'EUR_GBP', venue:'oanda', exchangeAccount:'oanda:live' }), /USD-quoted/);
  const spot = { spotGrid:true, symbol:'SOLUSDT', exchangeAccount:'demo:paper', lowerPrice:90, upperPrice:110, gridCount:3, investmentAmount:300 };
  assert.equal(gridRoutes.parseSpotConfig(spot).direction, 'long');
  assert.throws(() => gridRoutes.parseSpotConfig({ ...spot, symbol:'SOLBTC' }), /USDT-quoted pairs only/);
  assert.throws(() => gridRoutes.parseSpotConfig({ ...spot, symbol:'SOLEUR' }), /USDT-quoted pairs only/);
});

test('GRID-41: spot validation rejects post-floor min-notional and price bounds', () => {
  const bot = { symbol:'BTCUSDT', spotGrid:true, direction:'long', gridCount:3, lowerPrice:90, upperPrice:110, gridMode:'arithmetic', investmentAmount:30, feeRate:0.001, fundingMode:'quote', takeProfitEnabled:false, stopLossEnabled:false };
  // Per-level ~10 quote; minNotional 11 => final orders unviable.
  assert.throws(() => spotGrid.validateSpotSetup(bot, { ...FILTERS, minNotional:11 }, 100), /minimum|notional|too small/i);
  assert.throws(() => spotGrid.validateSpotSetup({ ...bot, investmentAmount:3000 }, { ...FILTERS, maxPrice:105 }, 100), /price|maximum/i);
});

test('DCA-41: duplicate ids and unknown params rejected; forged summary regenerated', () => {
  assert.throws(() => normalizeEntryTriggerConfig({ entryTrigger:'indicator', entryConditions:[
    {id:'c1',type:'RSI',params:{period:14,condition:'<',value:30}},
    {id:'c1',type:'RSI',params:{period:14,condition:'<',value:40}}]}), /duplicate/i);
  assert.throws(() => normalizeEntryTriggerConfig({ entryTrigger:'indicator', entryConditions:[
    {id:'c1',type:'RSI',params:{period:14,condition:'<',value:30,evil:1}}]}), /unknown|unsupported/i);
  const out = normalizeEntryTriggerConfig({ entryTrigger:'indicator', entryConditions:[
    {id:'c1',type:'RSI',label:'forged',summary:'forged',params:{period:14,condition:'<',value:30}}]});
  const cond = out.entryConditions[0];
  assert.equal(cond.label, '');
  assert.match(cond.summary, /RSI/);
  assert.doesNotMatch(cond.summary, /forged/);
});

test('DCA-37: preview rounding, unviable, unbounded, funding/spread estimates', () => {
  const cfg = { direction:'long', venue:'binance', baseOrderSize:100, safetyOrderSize:50, safetyOrderSizeScale:1, maxSafetyOrders:1, priceDeviationPct:5, priceDeviationScale:1, takeProfitPct:3, stopLossPct:0, leverage:2 };
  const p = dcaBot.__test.previewDca(cfg, 100, FILTERS);
  assert.equal(p.totalCapital, 150);
  assert.equal(p.unboundedLoss, true);
  assert.equal(p.maxLossAtStopIfAllFilled, null);
  assert.match(p.unboundedLossWarning, /UNBOUNDED/);
  assert.ok(Math.abs(p.estimatedFundingPerDay - 0.045) < 1e-9); // 150*0.0003
  assert.ok(Math.abs(p.estimatedSpreadSlippage - 0.03) < 1e-9); // 150*0.0002
  assert.ok(p.marginRequired > 75);
  const tiny = dcaBot.__test.previewDca({ ...cfg, baseOrderSize:4, safetyOrderSize:4, stopLossPct:2 }, 100, FILTERS);
  assert.equal(tiny.baseUnviable, true); // 4 < minNotional 5
});

test('DCA-34: protectionMissing respects user-disabled flag', () => {
  const bot = { stopLossPct:2 };
  assert.equal(dcaBot.__test.protectionMissing(bot, { takeProfitPrice:103, tpOrderId:'', slOrderId:'' }), true);
  assert.equal(dcaBot.__test.protectionMissing(bot, { takeProfitPrice:103, tpOrderId:'', slOrderId:'', protectionDisabledByUser:true }), false);
});

function installDcaFakes(bot, deal, broker) {
  const orig = { dealUpdateOne:DcaDeal.updateOne, dealFindOne:DcaDeal.findOne, botUpdateOne:DcaBot.updateOne, botFindOne:DcaBot.findOne, logCreate:BotLog.create, gridFindOne:GridBot.findOne };
  const state = { bot, deal, logs:[], notifications:[] };
  DcaDeal.updateOne = async (f,u) => { Object.assign(state.deal, clone(u.$set||{})); if(u.$inc) for(const [k,v] of Object.entries(u.$inc)) state.deal[k]=(Number(state.deal[k])||0)+v; return {modifiedCount:1}; };
  DcaDeal.findOne = () => chain(state.deal);
  DcaBot.updateOne = async (f,u) => { Object.assign(state.bot, clone(u.$set||{})); return {modifiedCount:1}; }; // $inc targets DB row; in-memory bot already patched by engine
  DcaBot.findOne = () => chain(state.bot);
  BotLog.create = async (doc) => { state.logs.push(doc); return doc; };
  GridBot.findOne = () => chain(null);
  dcaBot.setNotifier(async (_b,n)=>{ state.notifications.push(n); });
  return { state, restore(){ DcaDeal.updateOne=orig.dealUpdateOne; DcaDeal.findOne=orig.dealFindOne; DcaBot.updateOne=orig.botUpdateOne; DcaBot.findOne=orig.botFindOne; BotLog.create=orig.logCreate; GridBot.findOne=orig.gridFindOne; dcaBot.setNotifier(null); } };
}
const dcaBotFixture = (o={}) => ({ _id:'b1', userId:'u1', symbol:'BTCUSDT', venue:'binance', exchangeAccount:'demo:paper', direction:'long', status:'running', baseOrderSize:100, safetyOrderSize:50, maxSafetyOrders:1, priceDeviationPct:5, takeProfitPct:3, stopLossPct:2, cooldownAfterCloseMinutes:0, leverage:1, closedDeals:0, realizedPnl:0, feesPaid:0, health:'ok', ...o });
const dcaDealFixture = (o={}) => ({ _id:'d1', dcaBotId:'b1', userId:'u1', symbol:'BTCUSDT', direction:'long', status:'active', baseOrderPrice:100, baseOrderQty:1, safetyOrders:[], pendingSafety:null, averageEntryPrice:100, totalQty:1, closedQty:0, realizedGross:0, fees:0, fundingFees:0, takeProfitPrice:103, stopLossPrice:98, tpOrderId:'oldTp', slOrderId:'oldSl', dealVersion:0, openedAt:new Date(1000), ...o });

test('DCA-33: failed TP replacement keeps old protection; cancel-old failure cancels new', async () => {
  let broker = { async placeLimit(){ throw new Error('venue reject'); }, async cancelOrder(){ return {ok:true}; }, async getOrder(){ throw new Error('not found'); } };
  let bot=dcaBotFixture(), deal=dcaDealFixture();
  let fake=installDcaFakes(bot,deal,broker);
  try { await assert.rejects(()=>dcaBot.__test.placeTpOrder(bot,deal,broker,FILTERS),/venue reject/); assert.equal(deal.tpOrderId,'oldTp'); } finally { fake.restore(); }
  const cancelled=[];
  broker = { async placeLimit(){ return {orderId:'newTp',price:104}; },
    async cancelOrder(_s,id){ cancelled.push(String(id)); return String(id)==='oldTp' ? {ok:false,error:'busy'} : {ok:true}; },
    async getOrder(_s,id){ return {orderId:String(id),status:'NEW',executedQty:0}; } };
  bot=dcaBotFixture(); deal=dcaDealFixture(); fake=installDcaFakes(bot,deal,broker);
  try { await assert.rejects(()=>dcaBot.__test.placeTpOrder(bot,deal,broker,FILTERS),/double exit/); assert.equal(deal.tpOrderId,'oldTp'); assert.deepEqual(cancelled,['oldTp','newTp']); } finally { fake.restore(); }
});

test('DCA-36/50: finalize replay counts once; unverified sibling recorded orphan', async () => {
  const broker = { async cancelOrder(_s,id){ return String(id)==='oldTp' ? {ok:false,error:'busy'} : {ok:true}; },
    async getOrder(_s,id){ return {orderId:String(id),status:'NEW',executedQty:0}; } };
  const bot=dcaBotFixture();
  // Hand maths: gross 10 - fees 3 - funding 1 = pnl 6; feesPaid 4.
  const deal=dcaDealFixture({ realizedGross:10, fees:3, fundingFees:1 });
  const fake=installDcaFakes(bot,deal,broker);
  try {
    await dcaBot.__test.finalizeDeal(bot,deal,broker,{reason:'TP',exitPrice:110});
    assert.equal(bot.closedDeals,1); assert.equal(bot.realizedPnl,6); assert.equal(bot.feesPaid,4);
    assert.ok((deal.orphanOrderIds||[]).includes('oldTp'));
    await dcaBot.__test.finalizeDeal(bot,deal,broker,{reason:'TP',exitPrice:110});
    assert.equal(bot.closedDeals,1); assert.equal(bot.realizedPnl,6); assert.equal(bot.feesPaid,4);
  } finally { fake.restore(); }
});

test('DCA-50: orphan sweep cancels only non-live dca- client orders', async () => {
  const cancelled=[];
  const broker={ async getOpenOrders(){ return [
    {orderId:'1',clientOrderId:'dca-d1-tp-1'}, {orderId:'2',clientOrderId:'dca-old-tp-1'}, {orderId:'3',clientOrderId:'manual-1'}]; },
    async cancelOrder(_s,id){ cancelled.push(String(id)); return {ok:true}; }, async getOrder(){ throw new Error('not found'); } };
  const bot=dcaBotFixture(); const deal=dcaDealFixture({tpOrderId:'1',slOrderId:''});
  const fake=installDcaFakes(bot,deal,broker);
  // sweep reads active deals via DcaDeal.find if present; stub it.
  const origFind=DcaDeal.find; DcaDeal.find=()=>chain([deal]);
  try { await dcaBot.__test.sweepOrphanOrders(bot,broker,Date.now(),{force:true}); assert.deepEqual(cancelled,['2']); }
  finally { DcaDeal.find=origFind; fake.restore(); }
});

test('GRID-21/50 + DCA-51: OANDA unknown instrument fails closed; stop trigger side', async () => {
  const oanda = require('../oanda');
  const origRaw=oanda.getRawInstruments, origPlace=oanda.placeOrder, origPos=oanda.getPositions;
  const placed=[];
  try {
    oanda.getRawInstruments = async () => [];
    let broker = brokerLib.__test.makeOandaBroker({});
    await assert.rejects(()=>broker.placeMarket({symbol:'XXX_USD',side:'buy',quantity:10}),/metadata|no order was sent/i);
    oanda.getRawInstruments = async () => [{name:'XAU_USD',tradeUnitsPrecision:2,minimumTradeSize:0.01,displayPrecision:2}];
    oanda.getPositions = async () => [{symbol:'XAU_USD',side:'Buy',size:20,entryPrice:2400}];
    oanda.placeOrder = async (_s,p)=>{ placed.push(p); return {orderId:'o1',status:'PENDING',units:p.units}; };
    broker = brokerLib.__test.makeOandaBroker({});
    await broker.placeStopMarket({symbol:'XAU_USD',side:'sell',stopPrice:2376,quantity:10.999});
    assert.equal(placed[0].triggerCondition,'BID');
    assert.equal(placed[0].units,10.99); // floor to 2dp precision
    oanda.getPositions = async () => [{symbol:'XAU_USD',side:'Sell',size:10,entryPrice:2400}];
    broker = brokerLib.__test.makeOandaBroker({});
    await broker.placeStopMarket({symbol:'XAU_USD',side:'buy',stopPrice:2424,quantity:5});
    assert.equal(placed[1].triggerCondition,'ASK');
  } finally { oanda.getRawInstruments=origRaw; oanda.placeOrder=origPlace; oanda.getPositions=origPos; }
});

test('frontend GRID-67/68/73 + DCA-37 contracts present in source', () => {
  const root=path.join(__dirname,'..','..','frontend','src');
  const read=(p)=>fs.readFileSync(path.join(root,p),'utf8');
  const spotSetup=read('components/bots/GridSetupPage.jsx');
  const fxSetup=read('components/bots/ForexGridSetupPage.jsx');
  const modal=read('components/bots/DcaGridBots.jsx');
  const wizard=read('components/bots/DeployBotWizard.jsx');
  assert.match(spotSetup,/Could not verify your account balance/);
  assert.match(spotSetup,/idempotencyKey/);
  assert.match(fxSetup,/idempotencyKey/);
  assert.match(modal,/Demo forex marks are Yahoo-derived/);
  assert.match(modal,/UNBOUNDED/);
  assert.match(wizard,/UNBOUNDED/);
  assert.match(wizard,/idempotencyKey/);
});

test('GRID-73/28/50 frontend utils: specsMissing, level-at-price, capital split, venue symbols', async () => {
  const spot = await import(pathToFileURL(path.join(__dirname,'..','..','frontend','src','utils','spotGridMath.js')).href);
  const fxSrc = fs.readFileSync(path.join(__dirname,'..','..','frontend','src','utils','forexGridMath.js'),'utf8');
  assert.match(fxSrc,/specsMissing/); assert.match(fxSrc,/capitalInitialEntries/); assert.match(fxSrc,/requestedDirection/);
  const dep = await import(pathToFileURL(path.join(__dirname,'..','..','frontend','src','utils','dcaDeploy.js')).href);
  const cfg={lowerPrice:90,upperPrice:110,gridCount:3,gridMode:'arithmetic',investmentAmount:300,feeRate:0.001};
  assert.equal(spot.previewSpot(cfg,100,{}).specsMissing,true);
  const p=spot.previewSpot(cfg,100,FILTERS);
  assert.ok(p.levels.every((l)=>l.side==='buy'||l.side==='sell'));
  assert.ok(p.levels.filter((l)=>l.side==='buy').every((l)=>l.price<100));
  assert.ok(p.capitalAllLevels>p.capitalInitialEntries);
  assert.equal(spot.roundTick(0.000123456,1e-7),0.0001235);
  assert.equal(dep.symbolValidForVenue('EUR_USD','oanda'),true);
  assert.equal(dep.symbolValidForVenue('XXX_USD','oanda'),false);
  assert.equal(dep.symbolValidForVenue('EUR_USD','binance'),false);
  assert.equal(dep.symbolValidForVenue('BTCUSDT','binance'),true);
  assert.equal(dep.symbolValidForVenue('SOLBTC','binance'),false);
});

const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');

const BLACKLIST = new Set([
  'A','I','IT','BE','DO','GO','ON','AT','IN','IS','OR','AN','AS','BY',
  'HE','ME','MY','NO','OF','SO','TO','UP','US','WE','IF','OK',
  'ALL','ARE','BUT','FOR','GET','GOT','HAS','HIM','HIS','HOW',
  'ITS','LET','NEW','NOT','NOW','OLD','ONE','OUR','OUT','OWN',
  'PUT','SAY','SHE','THE','TOO','TWO','USE','WAS','WAY','WHO','WHY',
  'YOLO','DD','WSB','WTF','IMO','EDIT','CEO','IPO','ETF','USA',
  'GDP','FED','SEC','FDA','CDC','WHO','NATO','AFAIK','TLDR','TBH',
  'FOMO','HODL','LMAO','ATH','DIP','BULL','BEAR','EPS','PE','AI',
  'LOL','RIP','CAN','OTM','ITM','ATM','DTE','BPS','NEXT','LONG',
  'SHORT','CALLS','PUTS','CALL','PUT','BUY','SELL','HOLD','MOON',
  'MOASS','SQUEEZE','PRINT','BASED','RATIO','CHAD','GAIN','LOSS',
  'GAINS','LOSSES','PLAY','PLAYS','TRADE','TRADES','GREEN','RED',
  'HIGH','LOW','OPEN','CLOSE','PRE','AH','PM','EOD','EOW','EOM',
  'YTD','MOM','QOQ','YOY','RH','IBKR','TDA','FINRA',
  'CBOE','NYSE','NASDAQ','OTC','OTCBB','SPAC','SPACS','PIPE',
  'SAFE','NOTE','BOND','REPO','MBS','CDO','CDS','SWAP'
]);

// Curated list of real tickers for bare-word matching (no $ required).
// These are checked as whole words against the uppercased post text, so
// "nvda", "NVDA", and "$NVDA" all resolve to the same ticker.
const KNOWN_TICKERS = new Set([
  // ── WSB hall of fame / meme stocks ──
  'GME','AMC','BB','BBBY','CLOV','SPCE','WISH','SNDL','EXPR','KOSS',
  'NOK','TLRY','CTRM','NAKD','MVIS','PLTR','WKHS','SKLZ','CLNE',
  // ── Mega-cap tech ──
  'AAPL','MSFT','GOOGL','GOOG','META','AMZN','NVDA','TSLA','NFLX','ORCL',
  // ── Semiconductors ──
  'AMD','INTC','QCOM','AVGO','MU','MRVL','LRCX','AMAT','KLAC','ASML',
  'TSM','SMCI','ARM','MCHP','SWKS','SNDK','ALAB','WOLF','CRUS','MPWR',
  // ── Software / cloud ──
  'CRM','NOW','SNOW','DDOG','CRWD','NET','TWLO','MDB','TEAM','SHOP',
  'ZM','DOCN','GTLB','HUBS','WDAY','VEEV','SPLK','ESTC','FSLY',
  // ── Consumer tech / platforms ──
  'SNAP','UBER','LYFT','ABNB','COIN','HOOD','RBLX','SPOT','ROKU',
  'PINS','RDDT','BMBL',
  // ── EV / mobility ──
  'RIVN','LCID','NIO','XPEV','LI','NKLA','FSR','GOEV',
  // ── Finance / payments ──
  'JPM','BAC','GS','WFC','MS','AXP','SCHW','SOFI','AFRM','UPST',
  'PYPL','VISA','MA','V','SQ','INTU','BRKB',
  // ── ETFs / index products ──
  'SPY','QQQ','DIA','IWM','VTI','VOO','TLT','GLD','SLV','USO',
  'SQQQ','TQQQ','SPXU','SPXL','UVXY','SVXY','VIXY','SOXL','SOXS',
  'ARKK','ARKG','ARKW','ARKF','ARKX',
  // ── Healthcare / biotech ──
  'MRNA','PFE','JNJ','BNTX','ABBV','LLY','BMY','GILD','REGN','BIIB',
  'VRTX','NVAX','ISRG','TDOC','DOCS','RXRX',
  // ── Energy ──
  'XOM','CVX','COP','SLB','HAL','OXY','DVN','MRO','BP','SHEL',
  // ── Consumer / retail ──
  'WMT','COST','TGT','DIS','AMZN','NFLX','PARA','WBD','CMCSA',
  // ── Industrials / defense ──
  'BA','LMT','RTX','NOC','GE','CAT','DE',
  // ── Auto ──
  'TSLA','F','GM','TM',
  // ── Crypto-adjacent ──
  'MSTR','MARA','RIOT','HUT','CLSK','CIFR','BTBT',
  // ── Space / quantum / new tech ──
  'RKLB','LUNR','ASTS','IONQ','QUBT','RGTI','ARQQ','BWXT','SATL',
  // ── Chinese ADRs ──
  'BABA','JD','PDD','BIDU','KWEB',
]);


async function fetchJSON(url) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(15000)
  });
  if (res.status === 429) throw new Error('Rate limited by Reddit');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.trimStart().startsWith('<')) throw new Error(`Reddit returned HTML — possible block or redirect`);
  return JSON.parse(text);
}

function extractTickers(text) {
  const tickers = new Set();

  // Pass 1 — explicit $TICKER mentions (catches any symbol, known or not)
  const dollarPattern = /\$([A-Z]{1,5})\b/g;
  let match;
  while ((match = dollarPattern.exec(text)) !== null) {
    const t = match[1];
    if (t.length >= 2 && !BLACKLIST.has(t)) tickers.add(t);
  }

  // Pass 2 — bare words matched against curated ticker list.
  // Text is already uppercased by the caller, so "nvda" → "NVDA" here.
  // \b ensures whole-word matching: "NVIDIA" won't match "NVDA".
  const wordPattern = /\b([A-Z]{2,5})\b/g;
  while ((match = wordPattern.exec(text)) !== null) {
    if (KNOWN_TICKERS.has(match[1])) tickers.add(match[1]);
  }

  return tickers;
}

async function fetchWSBData(timeframe = 'live') {
  const base = 'https://www.reddit.com/r/wallstreetbets';
  const nowTs = Math.floor(Date.now() / 1000);

  // Choose endpoints and an optional earliest-timestamp cutoff per timeframe.
  // Reddit's top.json?t=hour is unreliable (returns 7 posts on average) so we
  // use new.json for the 1H window and filter by timestamp ourselves.
  let endpoints;
  let cutoffTs = 0; // 0 = no cutoff

  switch (timeframe) {
    case 'live':
      endpoints = [
        `${base}/hot.json?limit=100`,
        `${base}/new.json?limit=100`
      ];
      break;
    case 'hour':
      endpoints = [`${base}/new.json?limit=100`];
      cutoffTs  = nowTs - 3600;
      break;
    case 'day':
      // top-of-day can be sparse; supplement with hot feed
      endpoints = [
        `${base}/top.json?t=day&limit=100`,
        `${base}/hot.json?limit=100`
      ];
      cutoffTs = nowTs - 86400;
      break;
    default:
      endpoints = [`${base}/top.json?t=${timeframe}&limit=100`];
  }

  const results = await Promise.allSettled(endpoints.map(fetchJSON));
  const tickerMap  = new Map();
  const seenPostIds = new Set();
  let earliestTs = Infinity;
  let latestTs   = -Infinity;
  let totalPosts  = 0;

  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    const data = result.value;
    if (!data?.data?.children) continue;

    for (const child of data.data.children) {
      const post = child.data;
      if (seenPostIds.has(post.id)) continue;

      // Apply timestamp cutoff for time-filtered windows
      if (cutoffTs && post.created_utc < cutoffTs) continue;

      seenPostIds.add(post.id);
      totalPosts++;

      if (post.created_utc < earliestTs) earliestTs = post.created_utc;
      if (post.created_utc > latestTs)   latestTs   = post.created_utc;

      const text = `${post.title} ${post.selftext || ''}`.toUpperCase();
      const tickers = extractTickers(text);

      for (const ticker of tickers) {
        if (!tickerMap.has(ticker)) tickerMap.set(ticker, { count: 0, posts: [] });
        const entry = tickerMap.get(ticker);
        entry.count++;
        if (entry.posts.length < 8) {
          entry.posts.push({
            title: post.title,
            score: post.score,
            numComments: post.num_comments,
            url: `https://reddit.com${post.permalink}`,
            created: post.created_utc,
            flair: post.link_flair_text || null
          });
        }
      }
    }
  }

  // For live we have ~200 posts so require 2+ mentions to reduce noise.
  // For all other (sparser) windows, show everything detected.
  const minCount = timeframe === 'live' ? 2 : 1;

  const tickers = Array.from(tickerMap.entries())
    .map(([ticker, data]) => ({ ticker, ...data }))
    .filter(d => d.count >= minCount)
    .sort((a, b) => b.count - a.count)
    .slice(0, 60);

  return {
    tickers,
    totalPosts,
    timeframe,
    earliestTs: earliestTs === Infinity  ? null : earliestTs,
    latestTs:   latestTs   === -Infinity ? null : latestTs
  };
}

// ── Stock price data (Yahoo Finance, no key required) ────────────────────────

const stockCache = new Map(); // ticker → { data, ts }
const STOCK_TTL  = 30_000;   // 30 s

async function fetchStockData(ticker) {
  const cached = stockCache.get(ticker);
  if (cached && Date.now() - cached.ts < STOCK_TTL) return cached.data;

  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=5m&range=1d&includePrePost=false`;
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'application/json',
      },
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();

    const result = json?.chart?.result?.[0];
    if (!result) throw new Error('No data returned');

    const meta       = result.meta;
    const timestamps = result.timestamp ?? [];
    const quotes     = result.indicators?.quote?.[0] ?? {};
    const closes     = quotes.close  ?? [];
    const opens      = quotes.open   ?? [];

    // Day open = first non-null open candle
    const dayOpen = opens.find(v => v != null) ?? meta.regularMarketOpen ?? null;

    // Build chart series (filter nulls, keep [ts, price] pairs)
    const series = timestamps
      .map((t, i) => (closes[i] != null ? { t, price: closes[i] } : null))
      .filter(Boolean);

    const data = {
      symbol:      meta.symbol,
      name:        meta.shortName || meta.longName || ticker,
      price:       meta.regularMarketPrice,
      open:        dayOpen,
      prevClose:   meta.chartPreviousClose ?? meta.regularMarketPreviousClose,
      dayHigh:     meta.regularMarketDayHigh,
      dayLow:      meta.regularMarketDayLow,
      volume:      meta.regularMarketVolume,
      marketState: meta.marketState, // REGULAR | PRE | POST | CLOSED
      currency:    meta.currency ?? 'USD',
      series,
    };

    stockCache.set(ticker, { data, ts: Date.now() });
    return data;
  } catch (err) {
    console.error(`[stock] ${ticker}: ${err.message}`);
    return null;
  }
}

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    backgroundColor: '#0d1117',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();

  ipcMain.handle('fetch-wsb-data', async (event, timeframe = 'live') => {
    try {
      return { data: await fetchWSBData(timeframe), error: null };
    } catch (err) {
      return { data: null, error: err.message };
    }
  });

  ipcMain.handle('fetch-stock-data', async (event, ticker) => {
    try {
      return { data: await fetchStockData(ticker), error: null };
    } catch (err) {
      return { data: null, error: err.message };
    }
  });

  ipcMain.on('open-external', (event, url) => {
    shell.openExternal(url);
  });
});

app.on('window-all-closed', () => app.quit());

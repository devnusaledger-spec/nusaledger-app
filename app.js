// ==========================================
// 1. CONFIGURATION & INITIALIZATION
// ==========================================
const SUPABASE_URL = 'https://djrzmwoovfpipmqiapuk.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_s4gs7d4ylBU-ro20DHNhhw_myYwYwkU';
const supabaseClient = window.supabase ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const STORAGE_KEYS = {
  TX: 'nusaledger_transactions_v1',
  CREDIT: 'nusaledger_installments_v1',
  PRODUCTS: 'nusaledger_products_v1',
  PQC_CHAIN: 'nusaledger_pqc_head_v1',
  SUB_WALLET: 'nusaledger_subwallet_v1',
  WITHDRAW_HISTORY: 'nusaledger_withdraw_history_v1',
  DEV_PROFIT: 'nusaledger_dev_profit_v1',
 USER: 'nusaledger_user_v1',
  SANDBOX: 'nusaledger_sandbox_mode',
  THEME: 'nusaledger_dark_night_v1',
  SOUND_ON: 'nusaledger_sound_on_v1',
  SOUND_VOL: 'nusaledger_sound_vol_v1'
};

let posCart = [];
let html5QrScanner = null;
let lastGeneratedPosReceipt = null;
let isA11yActive = false;
let invoicePollTimer = null;

let currentUser = JSON.parse(localStorage.getItem(STORAGE_KEYS.USER) || 'null');
let compressedMediaQueue = []; // Array of { blob, type, ext, name }
let currentAuctionFilter = 'ALL';
let currentLang = 'en';

// Initialize Pi SDK v2.0 (100% Standalone Pi Developer Portal Mode)
let piSdkReady = false;

async function ensurePiSdkInitialized() {
  if (!window.Pi) {
    throw new Error('Pi SDK not loaded. Open this app inside Pi Browser.');
  }
  if (!piSdkReady) {
    await window.Pi.init({ version: '2.0' });
    piSdkReady = true;
  }
  const badgeEl = document.getElementById('envBadge');
  if (badgeEl) badgeEl.innerText = 'Pi Developer Portal';
}

function toggleSandboxMode() {
  const badgeEl = document.getElementById('envBadge');
  if (badgeEl) badgeEl.innerText = 'Pi Developer Portal';
}

// Verifikasi identitas langsung ke API resmi Pi Network (/v2/me) memakai accessToken dari Developer Portal
async function verifyWithDeveloperPortal(auth) {
  let verifiedUser = auth && auth.user ? { uid: auth.user.uid, username: auth.user.username } : null;

  if (auth && auth.accessToken) {
    try {
      const meRes = await fetch('https://api.minepi.com/v2/me', {
        headers: { Authorization: `Bearer ${auth.accessToken}` }
      });
      if (meRes.ok) {
        const meData = await meRes.json();
        if (meData && meData.uid) {
          verifiedUser = { uid: meData.uid, username: meData.username };
        }
      }
    } catch (e) {
      console.warn('Direct /v2/me check fallback:', e.message);
    }
  }

  if (!verifiedUser || !verifiedUser.uid) {
    throw new Error('Failed to retrieve Pi identity from Developer Portal.');
  }

  currentUser = verifiedUser;
  localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(currentUser));
  return currentUser;
}

// ==========================================
// 2. PI AUTHENTICATION (DEVELOPER PORTAL)
// ==========================================
async function connectPi() {
  try {
    await ensurePiSdkInitialized();
    const scopes = ['username', 'payments', 'wallet_address'];
    const auth = await window.Pi.authenticate(scopes, onIncompletePaymentFound);

    const verifiedUser = await verifyWithDeveloperPortal(auth);
    updateUserUI();

    if (supabaseClient) {
      await supabaseClient.from('users').upsert({
        pi_uid: verifiedUser.uid,
        username: verifiedUser.username,
        last_login: new Date().toISOString()
      });
    }
  } catch (err) {
    console.error('Pi Auth Error:', err);
    alert('Authentication cancelled or failed: ' + err.message);
  }
}

async function onIncompletePaymentFound(payment) {
  console.warn('Incomplete payment detected:', payment.identifier);
  try {
    if (payment.transaction && payment.transaction.txid) {
      await fetch('/api/pi-complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentId: payment.identifier,
          txid: payment.transaction.txid
        })
      });
    } else if (payment.status && !payment.status.developer_approved) {
      await fetch('/api/pi-approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentId: payment.identifier })
      });
    }
  } catch (err) {
    console.error('Incomplete payment recovery error:', err);
  }
}

const DEV_OWNER_USERNAME = 'afifmasfiqo';

function addDevNetProfit(amountPi) {
  const val = Number(amountPi || 0);
  if (val <= 0) return;
  const cur = parseFloat(localStorage.getItem(STORAGE_KEYS.DEV_PROFIT) || '0');
  const next = Number((cur + val).toFixed(6));
  localStorage.setItem(STORAGE_KEYS.DEV_PROFIT, String(next));
  updateDevProfitDisplay();
}

function updateDevProfitDisplay() {
  const vaultCard = document.getElementById('devProfitVaultCard');
  const balEl = document.getElementById('devProfitBalanceText');
  if (!vaultCard || !balEl) return;

  const isOwner = currentUser && currentUser.username && currentUser.username.toLowerCase() === DEV_OWNER_USERNAME;
  vaultCard.classList.toggle('hidden', !isOwner);
  const devBal = parseFloat(localStorage.getItem(STORAGE_KEYS.DEV_PROFIT) || '0');
  balEl.innerText = devBal.toFixed(4);
}

async function withdrawDevProfitPi() {
  const isID = currentLang === 'id';
  if (!currentUser || currentUser.username.toLowerCase() !== DEV_OWNER_USERNAME) {
    return alert(isID ? 'Akses ditolak: Khusus Developer.' : 'Unauthorized: Developer access only.');
  }
  const devBal = parseFloat(localStorage.getItem(STORAGE_KEYS.DEV_PROFIT) || '0');
  if (devBal < 0.05) {
    return alert(isID ? 'Minimal penarikan profit developer adalah 0.05 π.' : 'Minimum developer profit withdrawal is 0.05 π.');
  }

  const confirmMsg = isID
    ? `Tarik profit bersih developer sebesar ${devBal.toFixed(4)} π ke Pi Wallet @${currentUser.username}?`
    : `Withdraw ${devBal.toFixed(4)} π net developer profit to @${currentUser.username}'s Pi Wallet?`;

  showNlConfirm(confirmMsg, async () => {
    try {
      await ensurePiSdkInitialized();
      const auth = await window.Pi.authenticate(['username', 'payments', 'wallet_address'], onIncompletePaymentFound);
      await verifyWithDeveloperPortal(auth);
      const res = await fetch('/api/pi-payout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uid: currentUser.uid,
          amount: devBal,
          memo: 'NusaLedger Developer Net Profit Payout'
        })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || (isID ? 'Penarikan profit gagal' : 'Dev payout failed'));
      }

      localStorage.setItem(STORAGE_KEYS.DEV_PROFIT, '0');
      updateDevProfitDisplay();
      playScannerBeep();
      alert(
        isID
          ? `✅ Profit Dev sebesar ${devBal.toFixed(4)} π berhasil dikirim ke Pi Wallet Anda!\nTXID: ${data.txid || data.paymentId}`
          : `✅ Dev Profit of ${devBal.toFixed(4)} π sent to your Pi Wallet!\nTXID: ${data.txid || data.paymentId}`
      );
    } catch (err) {
      alert((isID ? 'Pemberitahuan penarikan profit: ' : 'Dev Profit Withdrawal notice: ') + err.message);
    }
  });
}

function updateUserUI() {
  if (currentUser) {
    document.getElementById('authBtn').innerText = `@${currentUser.username}`;
    document.getElementById('infoUsername').innerText = `@${currentUser.username}`;
    document.getElementById('infoUid').innerText = currentUser.uid;
    const contactInput = document.getElementById('aucContact');
    if (contactInput && !contactInput.value) contactInput.value = `@${currentUser.username}`;
  }
  updateDevProfitDisplay();
}

// ==========================================
// 3. LOCAL-FIRST STORAGE & CLOUD SYNC ENGINE
// ==========================================
function getLocalList(key) {
  return JSON.parse(localStorage.getItem(key) || '[]');
}

function saveLocalList(key, list) {
  localStorage.setItem(key, JSON.stringify(list));
  refreshDashboardStats();
}

function refreshDashboardStats() {
  const txs = getLocalList(STORAGE_KEYS.TX);
  const credits = getLocalList(STORAGE_KEYS.CREDIT);

  let totalPi = 0;
  let manualCount = 0;
  let unsyncedCount = 0;

  txs.forEach(t => {
    if (t.payment_method === 'PI_ONCHAIN') totalPi += Number(t.amount_pi || 0);
    else manualCount++;
    if (!t.synced) unsyncedCount++;
  });

  let activeCreditPi = 0;
  credits.forEach(c => {
    const remaining = Math.max(0, Number(c.principal_pi) - Number(c.paid_pi));
    activeCreditPi += remaining;
    if (!c.synced) unsyncedCount++;
  });

  document.getElementById('statPiVolume').innerText = totalPi.toFixed(2);
  document.getElementById('statManualCount').innerText = `${manualCount} Records`;
  document.getElementById('statActiveCredit').innerText = `${activeCreditPi.toFixed(2)} π`;
  document.getElementById('syncStatusText').innerText = `Local-First Storage Active (${unsyncedCount} pending)`;

  renderRecentTransactions(txs);
  renderInstallmentCards(credits);
}

async function syncToCloud() {
  if (!currentUser) {
    alert('Please connect your Pi account first before syncing to Cloud.');
    return;
  }
  if (!supabaseClient) return;

  const btn = document.getElementById('syncBtn');
  btn.innerText = 'Syncing...';

  try {
    const txs = getLocalList(STORAGE_KEYS.TX);
    const unsyncedTxs = txs.filter(t => !t.synced);

    if (unsyncedTxs.length > 0) {
      const payload = unsyncedTxs.map(({ synced, ...rest }) => ({
        ...rest,
        pi_uid: currentUser.uid
      }));
      const { error } = await supabaseClient.from('transactions').upsert(payload);
      if (error) throw error;
      txs.forEach(t => (t.synced = true));
      saveLocalList(STORAGE_KEYS.TX, txs);
    }

    const credits = getLocalList(STORAGE_KEYS.CREDIT);
    const unsyncedCredits = credits.filter(c => !c.synced);

    if (unsyncedCredits.length > 0) {
      const payload = unsyncedCredits.map(({ synced, ...rest }) => ({
        ...rest,
        pi_uid: currentUser.uid
      }));
      const { error } = await supabaseClient.from('installments').upsert(payload);
      if (error) throw error;
      credits.forEach(c => (c.synced = true));
      saveLocalList(STORAGE_KEYS.CREDIT, credits);
    }

    // Sync Barcode Product Catalog to Cloud (Best-effort backup)
    const products = getLocalList(STORAGE_KEYS.PRODUCTS);
    if (products.length > 0) {
      const prodPayload = products.map(p => ({
        id: `${currentUser.uid}_${p.barcode}`,
        pi_uid: currentUser.uid,
        barcode: p.barcode,
        name: p.name,
        cost_pi: Number(p.cost_pi || 0),
        price_pi: Number(p.price_pi || 0),
        stock_qty: Number(p.stock_qty ?? 0),
        updated_at: p.updated_at || new Date().toISOString()
      }));
     try {
        const { error: prodErr } = await supabaseClient.from('products').upsert(prodPayload);
        if (prodErr) console.warn('Product catalog sync warning:', prodErr.message);
      } catch (prodSyncErr) {
        console.warn('Product catalog sync error:', prodSyncErr.message);
      }
    }

    document.getElementById('lastSyncTime').innerText = new Date().toLocaleTimeString();
    alert('Cloud sync completed successfully.');
  } catch (err) {
    alert('Sync error: ' + err.message);
  } finally {
    btn.innerHTML = '<span>☁️</span><span>Sync Cloud</span>';
  }
}

// ==========================================
// 4. SMART MINIMARKET POS, BARCODE SCANNER, PQC SEAL, SUB-WALLET & ACCESSIBILITY
// ==========================================
function toggleAccessibilityMode() {
  isA11yActive = !isA11yActive;
  document.body.classList.toggle('hc-mode', isA11yActive);
  if (navigator.vibrate) navigator.vibrate(isA11yActive ? [80, 40, 80] : 50);
  speakAccessible(
    isA11yActive
      ? 'High contrast and voice assistant mode enabled.'
      : 'Standard visual mode restored.'
  );
}

function startVoiceCommand() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) return alert('Voice recognition is not supported on this browser.');

  const rec = new SpeechRec();
  rec.lang = currentLang === 'id' ? 'id-ID' : 'en-US';
  speakAccessible('Listening for command.');

  rec.onresult = (event) => {
    const cmd = event.results[0][0].transcript.toLowerCase();
    if (cmd.includes('scan') || cmd.includes('pindai')) {
      switchTab('pos');
      startBarcodeScanner('CART');
    } else if (cmd.includes('total') || cmd.includes('jumlah')) {
      const sub = posCart.reduce((acc, i) => acc + i.price_pi * i.qty, 0);
      speakAccessible(`Current cart total is ${sub.toFixed(2)} Pi.`);
    } else if (cmd.includes('bayar') || cmd.includes('pay')) {
      checkoutCartWithPi();
    } else if (cmd.includes('lelang') || cmd.includes('auction')) {
      switchTab('auction');
      speakAccessible('Opened P2P Auction tab.');
    } else if (cmd.includes('piutang') || cmd.includes('credit')) {
      switchTab('credit');
      speakAccessible('Opened Micro Credit tab.');
    } else {
      speakAccessible(`Command heard: ${cmd}`);
    }
  };
  rec.start();
}

let isSoundEnabled = localStorage.getItem(STORAGE_KEYS.SOUND_ON) !== 'false';
let soundVolumeLevel = localStorage.getItem(STORAGE_KEYS.SOUND_VOL) || 'HIGH';
let sharedAudioCtx = null;

function getAudioGainValue() {
  if (soundVolumeLevel === 'LOW') return 0.2;
  if (soundVolumeLevel === 'MEDIUM') return 0.5;
  return 0.9; // HIGH
}

async function playScannerBeep(freq = 1046.5, durationSec = 0.14) {
  if (!isSoundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      await sharedAudioCtx.resume();
    }

    const now = sharedAudioCtx.currentTime;
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();

    // Triangle wave cuts cleanly through mobile phone speakers in Pi Browser WebView
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);

    const vol = getAudioGainValue();
    gain.gain.setValueAtTime(vol, now);
    gain.gain.setValueAtTime(vol, now + durationSec * 0.65);
    gain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start(now);
    osc.stop(now + durationSec);
    if (navigator.vibrate) navigator.vibrate(40);
  } catch (e) {
    console.warn('Audio beep notice:', e);
  }
}

// Global UI click listener: play subtle tap beep on every button / menu press when Sound is ON
document.addEventListener('click', (e) => {
  if (!isSoundEnabled) return;
  const btn = e.target.closest('button');
  if (!btn) return;
  // Avoid double beep on buttons that already trigger custom melodies
  if (btn.id === 'soundMasterToggle' || btn.onclick?.toString().includes('testSoundBeep')) return;
  playScannerBeep(784, 0.07); // Crisp G5 menu tap tone
}, true);

function updateSoundControlUI() {
  const toggleBtn = document.getElementById('soundMasterToggle');
  const statusSub = document.getElementById('soundStatusSub');
  const statusIcon = document.getElementById('soundStatusIcon');
  const stateBox = document.getElementById('audioEngineStateText');

  if (toggleBtn) {
    toggleBtn.className = isSoundEnabled
      ? 'w-12 h-6 rounded-full bg-purple-600 p-0.5 transition-colors flex items-center justify-end'
      : 'w-12 h-6 rounded-full bg-slate-600 p-0.5 transition-colors flex items-center justify-start';
  }
  if (statusIcon) {
    statusIcon.innerText = isSoundEnabled ? '🔊' : '🔇';
    statusIcon.className = isSoundEnabled
      ? 'w-9 h-9 rounded-full bg-purple-500/20 text-purple-400 flex items-center justify-center text-base'
      : 'w-9 h-9 rounded-full bg-rose-500/20 text-rose-400 flex items-center justify-center text-base';
  }
  if (statusSub) {
    statusSub.innerText = isSoundEnabled
      ? 'ON — scanner & payment sounds enabled'
      : 'OFF — sounds muted';
    statusSub.className = isSoundEnabled
      ? 'text-[11px] text-emerald-400 font-semibold'
      : 'text-[11px] text-rose-400 font-semibold';
  }
  if (stateBox) {
    stateBox.innerText = isSoundEnabled
      ? `Audio: unlocked (${soundVolumeLevel}) • state: running`
      : 'Audio: muted';
    stateBox.className = isSoundEnabled ? 'text-emerald-400' : 'text-slate-400';
  }

  ['LOW', 'MEDIUM', 'HIGH'].forEach(lvl => {
    const btn = document.getElementById(`volBtn-${lvl}`);
    if (!btn) return;
    btn.className =
      lvl === soundVolumeLevel
        ? 'py-2 rounded-xl text-xs font-bold bg-purple-600 text-white shadow-sm'
        : 'py-2 rounded-xl text-xs font-bold bg-slate-100 text-slate-600 border border-slate-200';
  });
}

function toggleSoundMaster() {
  isSoundEnabled = !isSoundEnabled;
  localStorage.setItem(STORAGE_KEYS.SOUND_ON, String(isSoundEnabled));
  updateSoundControlUI();
  if (isSoundEnabled) {
    playScannerBeep(880, 0.12);
    setTimeout(() => playScannerBeep(1174.66, 0.16), 130);
  }
}

function setSoundVolume(level) {
  soundVolumeLevel = level;
  localStorage.setItem(STORAGE_KEYS.SOUND_VOL, level);
  updateSoundControlUI();
  if (isSoundEnabled) playScannerBeep(1046.5, 0.14);
}

function testSoundBeep() {
  if (!isSoundEnabled) {
    isSoundEnabled = true;
    localStorage.setItem(STORAGE_KEYS.SOUND_ON, 'true');
    updateSoundControlUI();
  }
  playScannerBeep(987.77, 0.11);
  setTimeout(() => playScannerBeep(1318.51, 0.18), 120);
  const stateBox = document.getElementById('audioEngineStateText');
  if (stateBox) {
    stateBox.innerText = `Beep played (${soundVolumeLevel}) • state: running`;
  }
}

function applySavedDarkNightTheme() {
  const saved = localStorage.getItem(STORAGE_KEYS.THEME);
  const isDark = saved === null ? true : saved === 'true'; // Default ON (Dark Obsidian)
  document.body.classList.toggle('dark-night', isDark);
  const btn = document.getElementById('themeToggleBtn');
  if (btn) btn.innerText = isDark ? '🌙' : '☀️';
}

function toggleDarkNightMode() {
  const nextDark = !document.body.classList.contains('dark-night');
  document.body.classList.toggle('dark-night', nextDark);
  localStorage.setItem(STORAGE_KEYS.THEME, String(nextDark));
  const btn = document.getElementById('themeToggleBtn');
  if (btn) btn.innerText = nextDark ? '🌙' : '☀️';
}

async function computePostQuantumSeal(payloadString) {
  const prevHash = localStorage.getItem(STORAGE_KEYS.PQC_CHAIN) || 'GENESIS_NUSALEDGER_PQC_2026';
  const enc = new TextEncoder().encode(`${prevHash}::${payloadString}`);
  const digest = await crypto.subtle.digest('SHA-512', enc);
  const hex = Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  localStorage.setItem(STORAGE_KEYS.PQC_CHAIN, hex);
  return { prevHash, pqcHash: hex };
}

function togglePosView(view) {
  ['cashier', 'catalog', 'wallet'].forEach(v => {
    document.getElementById(`pos${v.charAt(0).toUpperCase() + v.slice(1)}View`).classList.toggle('hidden', v !== view);
    const btn = document.getElementById(`subPos${v.charAt(0).toUpperCase() + v.slice(1)}Btn`);
    btn.className = v === view
      ? 'flex-1 py-2 rounded-lg bg-white text-indigo-900 shadow-sm'
      : 'flex-1 py-2 rounded-lg text-slate-600';
  });
  if (view === 'catalog') renderProductCatalog();
  if (view === 'wallet') updateSubWalletDisplay();
}

let currentScannerMode = 'CART';
let isTorchOn = false;

// Validate GS1 EAN-13 / EAN-8 / UPC-A Check Digit to reject blurry misreads automatically
function isValidRetailChecksum(code) {
  if (!/^\d{8}$|^\d{12}$|^\d{13}$/.test(code)) return true; // Allow non-GS1 custom/QR codes
  const digits = code.split('').map(Number);
  const checkDigit = digits.pop();
  let sum = 0;
  digits.reverse().forEach((d, idx) => {
    sum += d * (idx % 2 === 0 ? 3 : 1);
  });
  const calc = (10 - (sum % 10)) % 10;
  return calc === checkDigit;
}

// Compute Levenshtein edit distance to detect 1-2 digit misreads on crumpled packages
function getBarcodeDistance(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] =
        a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[a.length][b.length];
}

function startBarcodeScanner(targetMode) {
  if (!window.Html5Qrcode) return alert('Barcode scanner library still loading. Try again in a moment.');
  currentScannerMode = targetMode;
  isTorchOn = false;

  const box = document.getElementById('barcodeScannerBox');
  const label = document.getElementById('scannerModeLabel');
  box.classList.remove('hidden');
  label.innerText =
    targetMode === 'CATALOG'
      ? '📷 Scan Product Barcode for Catalog'
      : targetMode === 'PAY_INVOICE'
      ? '📷 Scan Cashier QR Bill to Pay'
      : '📷 Scan Customer Item Barcode';

  if (html5QrScanner) {
    html5QrScanner.stop().catch(() => {});
  }

  html5QrScanner = new Html5Qrcode('qr-reader');
  let lastScannedCode = '';
  let lastScanTime = 0;

 const scanBoxSize = targetMode === 'PAY_INVOICE' ? { width: 230, height: 230 } : { width: 250, height: 180 };

  html5QrScanner
    .start(
      { facingMode: 'environment' },
      {
        fps: 12,
        qrbox: scanBoxSize,
        experimentalFeatures: { useBarCodeDetectorIfSupported: true }
      },
      (decodedText) => {
        const cleanCode = decodedText.trim();
        const now = Date.now();
        if (cleanCode === lastScannedCode && now - lastScanTime < 1800) return;

        // Ignore blurry partial barcode reads with invalid GS1 check-digit
        if (targetMode !== 'PAY_INVOICE' && !isValidRetailChecksum(cleanCode)) {
          return;
        }

        lastScannedCode = cleanCode;
        lastScanTime = now;
        playScannerBeep();

        if (targetMode === 'CATALOG') {
          document.getElementById('catBarcode').value = cleanCode;
          speakAccessible(`Barcode ${cleanCode} captured.`);
          stopBarcodeScanner();
        } else if (targetMode === 'PAY_INVOICE') {
          stopBarcodeScanner();
          handleScannedInvoiceQr(cleanCode);
        } else {
          handleScannedBarcodeForCart(cleanCode);
        }
      },
      () => {}
    )
    .catch(err => {
      alert('Camera access required for barcode scanning: ' + err);
      box.classList.add('hidden');
    });
}

async function toggleScannerTorch() {
  if (!html5QrScanner) return;
  try {
    isTorchOn = !isTorchOn;
    await html5QrScanner.applyVideoConstraints({
      advanced: [{ torch: isTorchOn }]
    });
    document.getElementById('torchToggleBtn').innerText = isTorchOn ? '🔦 On' : '🔦 Flash';
  } catch (e) {
    alert('Camera flash/torch is not supported on this device.');
  }
}

function submitManualBarcodeFallback() {
  const code = document.getElementById('manualBarcodeInput').value.trim();
  if (!code) return;
  document.getElementById('manualBarcodeInput').value = '';
  playScannerBeep();

  if (currentScannerMode === 'CATALOG') {
    document.getElementById('catBarcode').value = code;
    stopBarcodeScanner();
  } else if (currentScannerMode === 'PAY_INVOICE') {
    stopBarcodeScanner();
    handleScannedInvoiceQr(code);
  } else {
    handleScannedBarcodeForCart(code);
  }
}

function stopBarcodeScanner() {
  if (html5QrScanner) {
    html5QrScanner.stop().catch(() => {});
    html5QrScanner = null;
  }
  isTorchOn = false;
  document.getElementById('barcodeScannerBox').classList.add('hidden');
}

function saveProductToCatalog() {
  const barcode = document.getElementById('catBarcode').value.trim();
  const name = document.getElementById('catName').value.trim();
  const cost = parseFloat(document.getElementById('catCost').value) || 0;
  const price = parseFloat(document.getElementById('catPrice').value);
  const stockRaw = parseInt(document.getElementById('catStock')?.value, 10);
  const stockQty = isNaN(stockRaw) ? 0 : Math.max(0, stockRaw);

  if (!barcode || !name || !price) return alert('Enter barcode, product name, and sell price.');

  const products = getLocalList(STORAGE_KEYS.PRODUCTS);
  const idx = products.findIndex(p => p.barcode === barcode);
  const entry = {
    id: 'PRD-' + barcode,
    barcode,
    name,
    cost_pi: cost,
    price_pi: price,
    stock_qty: stockQty,
    updated_at: new Date().toISOString()
  };

  if (idx >= 0) products[idx] = entry;
  else products.unshift(entry);

  saveLocalList(STORAGE_KEYS.PRODUCTS, products);
  document.getElementById('catBarcode').value = '';
  document.getElementById('catName').value = '';
  document.getElementById('catCost').value = '';
  document.getElementById('catPrice').value = '';
  if (document.getElementById('catStock')) document.getElementById('catStock').value = '';
  renderProductCatalog();
  speakAccessible(`Saved ${name} at ${price} Pi.`);
}

function editCatalogItem(barcode) {
  const item = getLocalList(STORAGE_KEYS.PRODUCTS).find(p => p.barcode === barcode);
  if (!item) return;
  document.getElementById('catBarcode').value = item.barcode;
  document.getElementById('catName').value = item.name;
  document.getElementById('catCost').value = item.cost_pi || 0;
  document.getElementById('catPrice').value = item.price_pi;
  if (document.getElementById('catStock')) {
    document.getElementById('catStock').value = item.stock_qty ?? 0;
  }
  document.getElementById('catName').focus();
}

function deleteCatalogItem(barcode) {
  const products = getLocalList(STORAGE_KEYS.PRODUCTS);
  const target = products.find(p => p.barcode === barcode);
  if (!target) return;
  if (!confirm(`Delete "${target.name}" (${barcode}) from catalog?`)) return;

  const updated = products.filter(p => p.barcode !== barcode);
  saveLocalList(STORAGE_KEYS.PRODUCTS, updated);
  renderProductCatalog();
}

function deductCatalogStock(soldItems) {
  if (!Array.isArray(soldItems) || !soldItems.length) return;
  const products = getLocalList(STORAGE_KEYS.PRODUCTS);
  let changed = false;

  soldItems.forEach(sold => {
    const prod = products.find(p => p.barcode === sold.barcode);
    if (prod && typeof prod.stock_qty === 'number') {
      prod.stock_qty = Math.max(0, prod.stock_qty - Number(sold.qty || 1));
      prod.updated_at = new Date().toISOString();
      changed = true;
    }
  });

  if (changed) {
    saveLocalList(STORAGE_KEYS.PRODUCTS, products);
    renderProductCatalog();
  }
}

function renderProductCatalog() {
  const list = getLocalList(STORAGE_KEYS.PRODUCTS);
  const el = document.getElementById('catalogList');
  if (!list.length) {
    el.innerHTML = '<p class="text-slate-400 text-center py-3">No barcode products saved yet.</p>';
    return;
  }
  el.innerHTML = list
    .map(p => {
      const stk = typeof p.stock_qty === 'number' ? p.stock_qty : 0;
      const stockBadge =
        stk <= 3
          ? `<span class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-400 font-bold text-[10px]">Stock: ${stk}</span>`
          : `<span class="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-400 font-bold text-[10px]">Stock: ${stk}</span>`;

      return `
    <div class="flex justify-between items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-100">
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5">
          <p class="font-bold text-slate-800 truncate">${p.name}</p>
          ${stockBadge}
        </div>
        <p class="text-[10px] font-mono text-slate-500 truncate">Code: ${p.barcode} • HPP: ${p.cost_pi} π</p>
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <span class="font-bold text-amber-700 mr-0.5">${p.price_pi} π</span>
        <button onclick="addProductObjToCart('${p.barcode}')" class="px-2 py-1 rounded-lg bg-indigo-900 text-white text-[10px] font-bold">+Cart</button>
        <button onclick="editCatalogItem('${p.barcode}')" title="Edit Item" class="px-1.5 py-1 rounded-lg bg-slate-200 text-slate-800 text-[10px] font-bold">✏️</button>
        <button onclick="deleteCatalogItem('${p.barcode}')" title="Delete Item" class="px-1.5 py-1 rounded-lg bg-rose-600/20 text-rose-400 text-[10px] font-bold">🗑️</button>
      </div>
    </div>`;
    })
    .join('');
}

// Instant Cashier Catalog Search Dropdown
function searchCatalogForCashier(query) {
  const box = document.getElementById('posCatalogSearchResults');
  const q = query.trim().toLowerCase();
  if (!q) {
    box.classList.add('hidden');
    return;
  }
  const products = getLocalList(STORAGE_KEYS.PRODUCTS);
  const matches = products.filter(
    p => p.name.toLowerCase().includes(q) || p.barcode.toLowerCase().includes(q)
  );

  if (!matches.length) {
    box.innerHTML = `<div class="p-2.5 text-[11px] text-slate-400">No matching item in catalog.</div>`;
  } else {
    box.innerHTML = matches
      .slice(0, 6)
      .map(
        p => `
      <button onclick="selectSearchCatalogItem('${p.barcode}')" class="w-full text-left px-3 py-2 hover:bg-indigo-50 flex justify-between items-center text-xs">
        <div>
          <p class="font-bold text-slate-800">${p.name}</p>
          <p class="text-[10px] font-mono text-slate-400">${p.barcode}</p>
        </div>
        <span class="font-extrabold text-amber-700">+ ${p.price_pi} π</span>
      </button>`
      )
      .join('');
  }
  box.classList.remove('hidden');
}

function selectSearchCatalogItem(barcode) {
  document.getElementById('posCatalogSearchInput').value = '';
  document.getElementById('posCatalogSearchResults').classList.add('hidden');
  playScannerBeep();
  addProductObjToCart(barcode);
}

// Smart Barcode Recovery when code is not found
function handleScannedBarcodeForCart(barcode) {
  const products = getLocalList(STORAGE_KEYS.PRODUCTS);
  const exactMatch = products.find(p => p.barcode === barcode);
  if (exactMatch) {
    addProductObjToCart(barcode);
    return;
  }

  // Pause camera & open Smart Recovery Modal (Stay on Cashier Tab!)
  stopBarcodeScanner();
  if (navigator.vibrate) navigator.vibrate([90, 50, 90]);
  speakAccessible(`Barcode ${barcode} not found. Rescan or register item.`);

  document.getElementById('recoveryBarcodeInput').value = barcode;
  document.getElementById('quickRegName').value = '';
  document.getElementById('quickRegCost').value = '';
  document.getElementById('quickRegPrice').value = '';

  // Check Fuzzy Match (1-2 digits misread due to blur/crumpled package)
  const fuzzyBox = document.getElementById('fuzzySuggestionBox');
  const fuzzyContent = document.getElementById('fuzzySuggestionContent');
  const nearMatch = products.find(p => getBarcodeDistance(p.barcode, barcode) <= 2);

  if (nearMatch) {
    fuzzyBox.classList.remove('hidden');
    fuzzyContent.innerHTML = `
      <div class="flex items-center justify-between gap-2 bg-white p-2 rounded-lg border border-amber-200">
        <div>
          <p class="text-xs font-bold text-slate-900">${nearMatch.name}</p>
          <p class="text-[10px] font-mono text-slate-500">Saved: ${nearMatch.barcode} • ${nearMatch.price_pi} π</p>
        </div>
        <button onclick="acceptFuzzyMatch('${nearMatch.barcode}')" class="px-2.5 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-extrabold text-[11px] shrink-0">
          Yes, Add
        </button>
      </div>`;
  } else {
    fuzzyBox.classList.add('hidden');
  }

  document.getElementById('unknownBarcodeModal').classList.remove('hidden');
}

function closeUnknownBarcodeModal() {
  document.getElementById('unknownBarcodeModal').classList.add('hidden');
}

function rescanAfterError() {
  closeUnknownBarcodeModal();
  startBarcodeScanner('CART');
}

function acceptFuzzyMatch(savedBarcode) {
  closeUnknownBarcodeModal();
  playScannerBeep();
  addProductObjToCart(savedBarcode);
}

function quickRegisterAndAddToCart() {
  const barcode = document.getElementById('recoveryBarcodeInput').value.trim();
  const name = document.getElementById('quickRegName').value.trim();
  const cost = parseFloat(document.getElementById('quickRegCost').value) || 0;
  const price = parseFloat(document.getElementById('quickRegPrice').value);

  if (!barcode || !name || !price || price <= 0) {
    return alert('Please enter valid product name and sell price.');
  }

  const products = getLocalList(STORAGE_KEYS.PRODUCTS);
  const idx = products.findIndex(p => p.barcode === barcode);
  const entry = {
    id: 'PRD-' + barcode,
    barcode,
    name,
    cost_pi: cost,
    price_pi: price,
    updated_at: new Date().toISOString()
  };

  if (idx >= 0) products[idx] = entry;
  else products.unshift(entry);

  saveLocalList(STORAGE_KEYS.PRODUCTS, products);
  closeUnknownBarcodeModal();
  playScannerBeep();
  addProductObjToCart(barcode);
}

function addProductObjToCart(barcode) {
  const found = getLocalList(STORAGE_KEYS.PRODUCTS).find(p => p.barcode === barcode);
  if (!found) return;
  const existing = posCart.find(i => i.barcode === barcode);
  if (existing) existing.qty += 1;
  else posCart.push({ ...found, qty: 1 });
  renderPosCart();
  const total = posCart.reduce((s, i) => s + i.price_pi * i.qty, 0);
  speakAccessible(`${found.name}, ${found.price_pi} Pi added. Total ${total.toFixed(2)} Pi.`);
}

function addManualItemToCart() {
  const name = document.getElementById('quickItemName').value.trim();
  const price = parseFloat(document.getElementById('quickItemPrice').value);
  if (!name || !price || price <= 0) return alert('Enter valid item name and Pi price.');

  posCart.push({ barcode: 'MAN-' + Date.now(), name, cost_pi: 0, price_pi: price, qty: 1 });
  document.getElementById('quickItemName').value = '';
  document.getElementById('quickItemPrice').value = '';
  renderPosCart();
  speakAccessible(`Added ${name} at ${price} Pi.`);
}

function changeCartQty(index, delta) {
  posCart[index].qty += delta;
  if (posCart[index].qty <= 0) posCart.splice(index, 1);
  renderPosCart();
}

function setCartQtyDirect(index) {
  const current = posCart[index];
  if (!current) return;
  const raw = prompt(`Enter quantity for "${current.name}":`, String(current.qty));
  if (raw === null) return;
  const num = parseInt(raw, 10);
  if (isNaN(num) || num <= 0) {
    posCart.splice(index, 1);
  } else {
    posCart[index].qty = num;
  }
  renderPosCart();
}

function removeCartItem(index) {
  posCart.splice(index, 1);
  renderPosCart();
}

function renderPosCart() {
  const container = document.getElementById('posCartList');
  if (!posCart.length) {
    container.innerHTML = '<p class="text-center text-slate-400 py-2">Cart is empty. Scan barcode or add item above.</p>';
    document.getElementById('cartSubtotalText').innerText = '0.0000 π';
    document.getElementById('cartFeeText').innerText = '0.0000 π';
    document.getElementById('cartTotalText').innerText = '0.0000 π';
    return;
  }

  let subtotal = 0;
  container.innerHTML = posCart
    .map((item, idx) => {
      const lineTotal = Number((item.price_pi * item.qty).toFixed(4));
      subtotal += lineTotal;
      return `
      <div class="flex justify-between items-center bg-slate-50 px-2.5 py-1.5 rounded-lg">
        <div class="truncate pr-2">
          <p class="font-bold text-slate-800 truncate">${item.name}</p>
          <p class="text-[10px] text-slate-500">${item.price_pi} π × ${item.qty} = <strong class="text-amber-600">${lineTotal} π</strong></p>
        </div>
        <div class="flex items-center gap-1 shrink-0">
         <button onclick="changeCartQty(${idx}, -1)" class="w-6 h-6 rounded bg-slate-600 text-white font-bold">-</button>
          <button onclick="setCartQtyDirect(${idx})" title="Tap to type Qty" class="font-bold min-w-[26px] h-6 px-1 rounded bg-white border border-slate-300 text-center">${item.qty}</button>
          <button onclick="changeCartQty(${idx}, 1)" class="w-6 h-6 rounded bg-indigo-900 text-white font-bold">+</button>
          <button onclick="removeCartItem(${idx})" title="Remove Item" class="w-6 h-6 rounded bg-rose-600/20 text-rose-400 font-bold ml-0.5">✕</button>
        </div>
      </div>`;
    })
    .join('');
  
  const fee = Number((subtotal * 0.005).toFixed(6));
  const total = Number((subtotal + fee).toFixed(6));
  document.getElementById('cartSubtotalText').innerText = `${subtotal.toFixed(4)} π`;
  document.getElementById('cartFeeText').innerText = `${fee.toFixed(4)} π`;
  document.getElementById('cartTotalText').innerText = `${total.toFixed(4)} π`;
}

async function executePiPayment({ amount, memo, metadata, onSuccess }) {
  try {
    await ensurePiSdkInitialized();
    const auth = await window.Pi.authenticate(['username', 'payments', 'wallet_address'], onIncompletePaymentFound);
    await verifyWithDeveloperPortal(auth);
    updateUserUI();
  } catch (authErr) {
    return alert('Please authorize Pi session first: ' + authErr.message);
  }

  window.Pi.createPayment(
    { amount, memo, metadata },
    {
    onReadyForServerApproval: async (paymentId) => {
        const appRes = await fetch('/api/pi-approve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paymentId })
        });
        if (!appRes.ok) {
          const errData = await appRes.json().catch(() => ({}));
          const msg = errData.error || `HTTP ${appRes.status}`;
          alert('⚠️ Server Approval Gagal: ' + msg);
          throw new Error(msg);
        }
      },
      onReadyForServerCompletion: async (paymentId, txid) => {
        const compRes = await fetch('/api/pi-complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paymentId, txid })
        });
        const compData = await compRes.json().catch(() => ({}));
        if (!compRes.ok || !compData.completed) {
          throw new Error(compData.error || 'Server completion verification failed');
        }
        if (onSuccess) await onSuccess(paymentId, txid);
      },
      onCancel: (paymentId) => console.log('Payment cancelled:', paymentId),
      onError: (error) => alert('Pi Payment Error: ' + error.message)
    }
  );
}

async function finalizeCartSale({ method, paymentId = null, txid = null }) {
  const customer = document.getElementById('posCustomer').value.trim() || 'Walk-in Customer';
  const subtotal = Number(posCart.reduce((s, i) => s + i.price_pi * i.qty, 0).toFixed(6));
  const totalCost = Number(posCart.reduce((s, i) => s + (i.cost_pi || 0) * i.qty, 0).toFixed(6));
  const fee = method === 'PI_ONCHAIN' ? Number((subtotal * 0.005).toFixed(6)) : 0;
  const netProfit = Number((subtotal - totalCost).toFixed(6));
  const summaryText = posCart.map(i => `${i.name} x${i.qty}`).join(', ');
  const txRecordId = 'NL-' + Date.now();

  const { prevHash, pqcHash } = await computePostQuantumSeal(
    `${txRecordId}|${customer}|${subtotal}|${txid || 'OFFCHAIN'}`
  );

  const record = {
    id: txRecordId,
    customer_name: customer,
    item_summary: summaryText,
    amount_pi: subtotal,
    fee_pi: fee,
    profit_pi: netProfit,
    items_json: [...posCart],
    pqc_hash: pqcHash,
    prev_pqc_hash: prevHash,
    payment_method: method,
    pi_payment_id: paymentId,
    txid: txid,
    status: 'COMPLETED',
    created_at: new Date().toISOString(),
    synced: false
  };

  const txs = getLocalList(STORAGE_KEYS.TX);
  txs.unshift(record);
  saveLocalList(STORAGE_KEYS.TX, txs);

 // Credit 100% item subtotal to Merchant Sub-Wallet & route 0.5% buyer fee to Dev Profit Vault
  if (method === 'PI_ONCHAIN') {
    const netMerchantShare = Number(subtotal.toFixed(6));
    const currentSubBal = parseFloat(localStorage.getItem(STORAGE_KEYS.SUB_WALLET) || '0');
    const newSubBal = Number((currentSubBal + netMerchantShare).toFixed(6));
    localStorage.setItem(STORAGE_KEYS.SUB_WALLET, String(newSubBal));
    addDevNetProfit(fee);
    updateSubWalletDisplay();

    if (supabaseClient && currentUser) {
      await supabaseClient
        .from('users')
        .update({ withdrawable_balance_pi: newSubBal, last_pqc_hash: pqcHash })
        .eq('pi_uid', currentUser.uid);
    }
  }

 deductCatalogStock(posCart);
  posCart = [];
  document.getElementById('posCustomer').value = '';
  renderPosCart();
  updateDailyProfitStat();
  openRetailPqcReceipt(record);
  if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
  speakAccessible(`Payment complete. Total ${subtotal.toFixed(2)} Pi. Post-Quantum receipt generated.`);
}

function checkoutCartWithPi() {
  if (!posCart.length) return alert('Cart is empty.');
  const subtotal = Number(posCart.reduce((s, i) => s + i.price_pi * i.qty, 0).toFixed(6));
  const fee = Number((subtotal * 0.005).toFixed(6));
  const totalCharge = Number((subtotal + fee).toFixed(6));

  executePiPayment({
    amount: totalCharge,
    memo: `NusaLedger Retail POS (${posCart.length} items)`,
    metadata: { type: 'POS_CART', subtotal, fee },
    onSuccess: async (paymentId, txid) => {
      await finalizeCartSale({ method: 'PI_ONCHAIN', paymentId, txid });
      await syncToCloud();
    }
  });
}

async function checkoutCartManual() {
  if (!posCart.length) return alert('Cart is empty.');
  await finalizeCartSale({ method: 'MANUAL_RECORD' });
}

// --- CASHIER QR INVOICE (2-DEVICE MERCHANT -> CUSTOMER FLOW) ---
const settledInvoiceIds = new Set();

async function handleMerchantInvoicePaid(data) {
  if (!data || settledInvoiceIds.has(data.id)) return;
  settledInvoiceIds.add(data.id);

  if (invoicePollTimer) {
    clearInterval(invoicePollTimer);
    invoicePollTimer = null;
  }

  // Double success chime & haptic vibration
  playScannerBeep();
  setTimeout(playScannerBeep, 180);
  if (navigator.vibrate) navigator.vibrate([120, 60, 180]);

 // Credit 100% item subtotal to Merchant Sub-Wallet & route 0.5% fee to Dev Profit Vault
  const netMerchantShare = Number(Number(data.amount_pi).toFixed(6));
  const currentSubBal = parseFloat(localStorage.getItem(STORAGE_KEYS.SUB_WALLET) || '0');
  const newSubBal = Number((currentSubBal + netMerchantShare).toFixed(6));
  localStorage.setItem(STORAGE_KEYS.SUB_WALLET, String(newSubBal));
  addDevNetProfit(Number(data.fee_pi));
  updateSubWalletDisplay();
  
  if (supabaseClient && currentUser) {
    await supabaseClient
      .from('users')
      .update({ withdrawable_balance_pi: newSubBal, last_pqc_hash: data.pqc_hash })
      .eq('pi_uid', currentUser.uid);
  }

  // Save to local ledger & clear cashier cart
  const txs = getLocalList(STORAGE_KEYS.TX);
  if (!txs.some(t => t.id === data.id)) {
    txs.unshift({ ...data, synced: true });
    saveLocalList(STORAGE_KEYS.TX, txs);
  }
 deductCatalogStock(data.items_json || posCart);
  posCart = [];
  renderPosCart();
  updateDailyProfitStat();
  
  // Switch QR Modal to Professional "Payment Received" Screen
  const modal = document.getElementById('cashierQrModal');
  modal.classList.remove('hidden');
  document.getElementById('qrWaitingState').classList.add('hidden');
  document.getElementById('qrPaidSuccessState').classList.remove('hidden');
  document.getElementById('qrPaidSummaryText').innerHTML = `
    Paid by <strong>@${data.payer_username || 'Customer'}</strong><br/>
    Net Credited to Sub-Wallet: <strong class="text-emerald-700">+${netMerchantShare.toFixed(4)} π</strong><br/>
    <span class="text-[11px] font-mono text-slate-400">TXID: ${(data.txid || 'ON-CHAIN').slice(0, 16)}...</span>
  `;

  document.getElementById('openPaidReceiptBtn').onclick = () => {
    closeCashierQrModal();
    openRetailPqcReceipt(data);
  };

  speakAccessible(`Payment received from ${data.payer_username || 'customer'}. ${netMerchantShare.toFixed(2)} Pi credited to merchant wallet.`);
}

async function checkSingleInvoiceStatus(invoiceId) {
  if (!supabaseClient) return;
  const { data } = await supabaseClient
    .from('transactions')
    .select('*')
    .eq('id', invoiceId)
    .single();

  if (data && data.status === 'COMPLETED') {
    await handleMerchantInvoicePaid(data);
  }
}

async function createCustomerQrInvoice() {
  if (!posCart.length) return alert('Cart is empty. Scan or add items first.');
  if (!currentUser) return alert('Please connect your Merchant Pi account first.');
  if (!supabaseClient) return alert('Cloud connection required for QR Invoice.');

  const subtotal = Number(posCart.reduce((s, i) => s + i.price_pi * i.qty, 0).toFixed(6));
  const totalCost = Number(posCart.reduce((s, i) => s + (i.cost_pi || 0) * i.qty, 0).toFixed(6));
  const fee = Number((subtotal * 0.005).toFixed(6));
  const totalCharge = Number((subtotal + fee).toFixed(6));
  const netProfit = Number((subtotal - totalCost).toFixed(6));
  const summaryText = posCart.map(i => `${i.name} x${i.qty}`).join(', ');
  const invoiceId = 'INV-' + Date.now();

  const { prevHash, pqcHash } = await computePostQuantumSeal(
    `${invoiceId}|${currentUser.uid}|${subtotal}|QR_INVOICE`
  );

  const invoicePayload = {
    id: invoiceId,
    pi_uid: currentUser.uid,
    merchant_uid: currentUser.uid,
    merchant_username: currentUser.username,
    customer_name: document.getElementById('posCustomer').value.trim() || 'QR Counter Buyer',
    item_summary: summaryText,
    amount_pi: subtotal,
    fee_pi: fee,
    profit_pi: netProfit,
    items_json: [...posCart],
    pqc_hash: pqcHash,
    prev_pqc_hash: prevHash,
    payment_method: 'PI_ONCHAIN',
    status: 'PENDING_QR',
    created_at: new Date().toISOString()
  };

// Pastikan pi_uid merchant terdaftar di tabel induk 'users' sebelum insert ke 'transactions'
  await supabaseClient.from('users').upsert({
    pi_uid: currentUser.uid,
    username: currentUser.username || 'pioneer',
    last_login: new Date().toISOString()
  });

  const { error } = await supabaseClient.from('transactions').insert(invoicePayload);
  if (error) return alert('Failed to generate QR bill: ' + error.message);

  // Reset modal to Waiting State & render QR Code
  document.getElementById('qrWaitingState').classList.remove('hidden');
  document.getElementById('qrPaidSuccessState').classList.add('hidden');
  document.getElementById('qrMerchantHeader').innerText = `Merchant Store: @${currentUser.username}`;
  document.getElementById('qrTotalAmountText').innerText = `${totalCharge.toFixed(4)} π`;
  document.getElementById('qrInvoiceCodeText').innerText = `Bill ID: ${invoiceId}`;
  document.getElementById('manualCheckInvBtn').onclick = () => checkSingleInvoiceStatus(invoiceId);

  const qrBox = document.getElementById('invoiceQrContainer');
  qrBox.innerHTML = '';
  new QRCode(qrBox, {
    text: `NUSALEDGER_INV:${invoiceId}`,
    width: 190,
    height: 190
  });

  document.getElementById('cashierQrModal').classList.remove('hidden');
  speakAccessible(`QR bill generated for ${totalCharge.toFixed(2)} Pi. Waiting for customer scan.`);

  // Poll every 2.5 seconds until customer completes payment
  if (invoicePollTimer) clearInterval(invoicePollTimer);
  invoicePollTimer = setInterval(() => checkSingleInvoiceStatus(invoiceId), 2500);
}

function closeCashierQrModal() {
  if (invoicePollTimer) {
    clearInterval(invoicePollTimer);
    invoicePollTimer = null;
  }
  document.getElementById('cashierQrModal').classList.add('hidden');
}

async function handleScannedInvoiceQr(rawQrText) {
  const invoiceId = rawQrText.replace('NUSALEDGER_INV:', '').trim();
  if (!supabaseClient) return alert('Cloud connection required.');

  const { data: inv, error } = await supabaseClient
    .from('transactions')
    .select('*')
    .eq('id', invoiceId)
    .single();

  if (error || !inv) return alert('Invalid or expired store QR bill.');
  if (inv.status === 'COMPLETED') return alert('This bill has already been paid.');

  const totalCharge = Number((Number(inv.amount_pi) + Number(inv.fee_pi)).toFixed(6));
  document.getElementById('buyerInvoiceDetails').innerHTML = `
    <p><strong>STORE MERCHANT:</strong> @${inv.merchant_username || 'Merchant'}</p>
    <p><strong>BILL ID:</strong> ${inv.id}</p>
    <p><strong>ITEMS:</strong> ${inv.item_summary}</p>
    <p><strong>SUBTOTAL:</strong> ${Number(inv.amount_pi).toFixed(4)} π</p>
    <p><strong>APP FEE (0.5%):</strong> ${Number(inv.fee_pi).toFixed(4)} π</p>
    <p class="text-sm font-extrabold text-amber-600 pt-1">TOTAL TO PAY: ${totalCharge.toFixed(4)} π</p>
  `;

  const payBtn = document.getElementById('confirmBuyerPayBtn');
  payBtn.onclick = () => {
    executePiPayment({
      amount: totalCharge,
      memo: `Pay Store @${inv.merchant_username}: ${inv.item_summary}`,
      metadata: { type: 'CUSTOMER_QR_PAY', invoiceId: inv.id, merchantUid: inv.merchant_uid },
      onSuccess: async (paymentId, txid) => {
        await supabaseClient
          .from('transactions')
          .update({
            status: 'COMPLETED',
            pi_payment_id: paymentId,
            txid: txid,
            payer_username: currentUser ? currentUser.username : 'Customer',
            customer_name: currentUser ? `@${currentUser.username}` : inv.customer_name
          })
          .eq('id', inv.id);

        document.getElementById('buyerPayModal').classList.add('hidden');
        inv.status = 'COMPLETED';
        inv.txid = txid;
        openRetailPqcReceipt(inv);
        speakAccessible(`Payment of ${totalCharge.toFixed(2)} Pi to store completed.`);
      }
    });
  };

  document.getElementById('buyerPayModal').classList.remove('hidden');
}

function openRetailPqcReceipt(rec) {
  lastGeneratedPosReceipt = rec;
  const isID = currentLang === 'id';
  const storeName = getStoreHeaderName().toUpperCase();
  const cashierName = rec.merchant_username
    ? `@${rec.merchant_username}`
    : (currentUser && currentUser.username ? `@${currentUser.username}` : (isID ? 'Kasir' : 'Cashier'));

  const itemsLines = (rec.items_json || [])
    .map(i => `${i.name.slice(0, 18).padEnd(18, ' ')} x${i.qty}  ${(i.price_pi * i.qty).toFixed(2)}π`)
    .join('\n');

  const receiptStr = [
    `  ${storeName}`,
    `   ${isID ? 'Struk Resmi Retail Web3' : 'Official Web3 Retail Receipt'}`,
    `--------------------------------`,
    `${isID ? 'No Struk' : 'Receipt '} : ${rec.id}`,
    `${isID ? 'Tanggal ' : 'Date    '} : ${new Date(rec.created_at).toLocaleString()}`,
    `${isID ? 'Kasir   ' : 'Cashier '} : ${cashierName}`,
    `${isID ? 'Pembeli ' : 'Customer'} : ${rec.customer_name}`,
    `${isID ? 'Metode  ' : 'Method  '} : ${rec.payment_method}`,
    `--------------------------------`,
    itemsLines || rec.item_summary,
    `--------------------------------`,
    `Subtotal : ${Number(rec.amount_pi).toFixed(4)} Pi`,
    `${isID ? 'Biaya App' : 'App Fee '} : ${Number(rec.fee_pi).toFixed(4)} Pi`,
    `TOTAL    : ${(Number(rec.amount_pi) + Number(rec.fee_pi)).toFixed(4)} Pi`,
    rec.txid ? `TXID     : ${rec.txid.slice(0, 18)}...` : `${isID ? 'Buku     ' : 'Ledger   '} : Local-First Verified`,
    `--------------------------------`,
    `PQC-SHA512 SEAL:`,
    `${(rec.pqc_hash || '').slice(0, 32)}...`,
    `   ${isID ? 'Terima Kasih Telah Berbelanja!' : 'Thank You for Shopping!'}`,
    `   Powered by NusaLedgerApp`
  ].join('\n');

  document.getElementById('posReceiptTextBox').innerText = receiptStr;
  document.getElementById('posReceiptModal').classList.remove('hidden');
}

function copyPosReceiptText() {
  const txt = document.getElementById('posReceiptTextBox').innerText;
  navigator.clipboard.writeText(txt).then(() => alert('Retail receipt copied! Ready to send to buyer.'));
}

async function sharePosReceiptText() {
  const textBox = document.getElementById('posReceiptTextBox');
  if (!textBox) return;
  const txt = textBox.innerText;
  if (navigator.share) {
    try {
      await navigator.share({
        title: 'NusaLedger POS Receipt',
        text: txt
      });
      return;
    } catch (e) {
      // Fallback to copy if share sheet dismissed
    }
  }
  copyPosReceiptText();
}

async function printThermalBluetooth() {
  if (!navigator.bluetooth) {
    return alert('Web Bluetooth is not supported in this browser. Use PNG or Copy Receipt instead.');
  }
  try {
    const device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: ['000018f0-0000-1000-8000-00805f9b34fb']
    });
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService('000018f0-0000-1000-8000-00805f9b34fb');
    const char = await service.getCharacteristic('00002af1-0000-1000-8000-00805f9b34fb');
    const text = document.getElementById('posReceiptTextBox').innerText + '\n\n\n';
    const encoder = new TextEncoder();
    await char.writeValue(encoder.encode(text));
    alert('Sent to Thermal Bluetooth Printer!');
  } catch (err) {
    alert('Bluetooth Printer notice: ' + err.message);
  }
}

function updateDailyProfitStat() {
  const txs = getLocalList(STORAGE_KEYS.TX);
  const todayStr = new Date().toDateString();
  const profit = txs
    .filter(t => new Date(t.created_at).toDateString() === todayStr)
    .reduce((s, t) => s + Number(t.profit_pi || 0), 0);
  const el = document.getElementById('dailyProfitStat');
  if (el) el.innerText = `${profit.toFixed(4)} π`;
}

function showDailyClosingReport() {
  const txs = getLocalList(STORAGE_KEYS.TX);
  const todayStr = new Date().toDateString();
  const todayTxs = txs.filter(t => new Date(t.created_at).toDateString() === todayStr);
  const piSum = todayTxs.filter(t => t.payment_method === 'PI_ONCHAIN').reduce((s, t) => s + Number(t.amount_pi), 0);
  const manSum = todayTxs.filter(t => t.payment_method !== 'PI_ONCHAIN').reduce((s, t) => s + Number(t.amount_pi), 0);
  const profitSum = todayTxs.reduce((s, t) => s + Number(t.profit_pi || 0), 0);

  alert(
    `📊 END-OF-DAY CLOSING (${todayStr})\n` +
      `• Total Transactions: ${todayTxs.length}\n` +
      `• Pi On-Chain Sales: ${piSum.toFixed(4)} π\n` +
      `• Off-Chain Manual Sales: ${manSum.toFixed(4)} π\n` +
      `• Estimated Net Profit: ${profitSum.toFixed(4)} π`
  );
}

function updateSubWalletDisplay() {
  const bal = parseFloat(localStorage.getItem(STORAGE_KEYS.SUB_WALLET) || '0');
  const el = document.getElementById('subWalletBalanceText');
  if (el) el.innerText = bal.toFixed(4);
  renderSubWalletHistory();
}

function copyWithdrawTxid(txid) {
  if (!txid) return;
  navigator.clipboard.writeText(txid).then(() => {
    alert('✅ Blockchain TXID copied to clipboard!');
  });
}

function renderSubWalletHistory() {
  const listEl = document.getElementById('subWalletHistoryList');
  const badgeEl = document.getElementById('withdrawCountBadge');
  if (!listEl) return;

  const history = getLocalList(STORAGE_KEYS.WITHDRAW_HISTORY);
  if (badgeEl) badgeEl.innerText = `${history.length} Payout${history.length === 1 ? '' : 's'}`;

  if (!history.length) {
    listEl.innerHTML = '<p class="text-center text-slate-400 py-3">No withdrawals recorded yet.</p>';
    return;
  }

  listEl.innerHTML = history
    .map(w => {
      const txHash = w.txid || '';
      const shortTx = txHash ? `${txHash.slice(0, 10)}...${txHash.slice(-6)}` : w.payment_id || 'VERIFIED';
      const explorerBase =
        w.network === 'Pi Network'
          ? 'https://blockexplorer.minepi.com/mainnet/transactions/'
          : 'https://blockexplorer.minepi.com/testnet/transactions/';

      return `
      <div class="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
        <div class="flex items-center justify-between">
          <span class="font-extrabold text-emerald-700 text-sm">+${Number(w.net_amount).toFixed(4)} π Sent</span>
          <span class="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 font-bold text-[10px]">✓ On-Chain</span>
        </div>
        <div class="text-[11px] text-slate-600 flex justify-between">
          <span>Gross: ${Number(w.gross_amount).toFixed(4)} π</span>
          <span>Fee: -${Number(w.fee_amount).toFixed(4)} π</span>
        </div>
        <div class="text-[10px] text-slate-500 flex justify-between items-center pt-1 border-t border-slate-200/70">
          <span>${new Date(w.created_at).toLocaleString()}</span>
          <span class="font-semibold text-indigo-900">@${w.username || 'Pioneer'}</span>
        </div>
        <div class="flex items-center justify-between gap-1.5 pt-0.5">
          <span class="text-[10px] font-mono text-slate-500 truncate">TXID: ${shortTx}</span>
          <div class="flex items-center gap-1 shrink-0">
            ${
              txHash
                ? `<button onclick="copyWithdrawTxid('${txHash}')" class="px-2 py-0.5 rounded bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-[10px]">📋 Copy</button>
                   <a href="${explorerBase}${txHash}" target="_blank" rel="noopener noreferrer" class="px-2 py-0.5 rounded bg-indigo-900 text-white font-bold text-[10px]">Explorer ↗</a>`
                : ''
            }
          </div>
        </div>
      </div>`;
    })
    .join('');
}

function setMaxWithdrawAmount() {
  const availBal = parseFloat(localStorage.getItem(STORAGE_KEYS.SUB_WALLET) || '0');
  const input = document.getElementById('wdAmountInput');
  if (input) {
    input.value = availBal > 0 ? availBal.toFixed(4) : '';
  }
}

async function withdrawSubWalletPi() {
  const isID = currentLang === 'id';
  if (!window.Pi) {
    return alert(isID ? 'Pi SDK tidak terdeteksi. Buka aplikasi di dalam Pi Browser.' : 'Pi SDK not detected. Please open in Pi Browser.');
  }

  const availBal = parseFloat(localStorage.getItem(STORAGE_KEYS.SUB_WALLET) || '0');
  if (availBal < 0.1) {
    return alert(isID ? 'Minimal saldo yang bisa ditarik adalah 0.10 π.' : 'Minimum withdrawable balance is 0.10 π.');
  }

  const inputEl = document.getElementById('wdAmountInput');
  const rawInput = inputEl ? parseFloat(inputEl.value) : NaN;
  const grossWithdraw = !isNaN(rawInput) && rawInput > 0 ? rawInput : availBal;

  if (grossWithdraw < 0.1) {
    return alert(isID ? 'Jumlah penarikan minimal 0.10 π.' : 'Minimum withdrawal amount is 0.10 π.');
  }
  if (grossWithdraw > availBal) {
    return alert(
      isID
        ? `Jumlah melebihi saldo tersedia (${availBal.toFixed(4)} π).`
        : `Amount exceeds available balance (${availBal.toFixed(4)} π).`
    );
  }

  // Win-Win Withdrawal Fee: 1.5% ecosystem maintenance + 0.02 π blockchain gas buffer
  const withdrawFee = Number((grossWithdraw * 0.015 + 0.02).toFixed(6));
  const netPayout = Number((grossWithdraw - withdrawFee).toFixed(6));

  if (netPayout <= 0.01) {
    return alert(isID ? 'Nominal terlalu kecil untuk menutup biaya jaringan.' : 'Amount too low to cover network gas fee.');
  }

  try {
    await ensurePiSdkInitialized();
    const auth = await window.Pi.authenticate(
      ['username', 'payments', 'wallet_address'],
      onIncompletePaymentFound
    );
    await verifyWithDeveloperPortal(auth);
    updateUserUI();

    const confirmMsg = isID
      ? `💸 RINCIAN PENARIKAN (@${currentUser.username})\n` +
        `• Jumlah Tarik      : ${grossWithdraw.toFixed(4)} π\n` +
        `• Biaya Layanan/Gas : -${withdrawFee.toFixed(4)} π (1.5% + 0.02 π)\n` +
        `• Diterima Bersih   : ${netPayout.toFixed(4)} π\n\n` +
        `Lanjutkan penarikan ke Pi Wallet pribadi Anda?`
      : `💸 WITHDRAWAL BREAKDOWN (@${currentUser.username})\n` +
        `• Withdrawal Amount  : ${grossWithdraw.toFixed(4)} π\n` +
        `• Service & Gas Fee  : -${withdrawFee.toFixed(4)} π (1.5% + 0.02 π)\n` +
        `• Net Received       : ${netPayout.toFixed(4)} π\n\n` +
        `Proceed withdrawal to your personal Pi Wallet?`;

    showNlConfirm(confirmMsg, async () => {
      try {
        const res = await fetch('/api/pi-payout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uid: currentUser.uid,
            amount: netPayout,
            grossAmount: grossWithdraw,
            feeAmount: withdrawFee,
            memo: `NusaLedger Net Payout (@${currentUser.username})`
          })
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || (isID ? 'Penarikan gagal' : 'Withdrawal failed'));
        }

        // Save permanent withdrawal record in Sub-Wallet History
        const payoutRecord = {
          id: 'WD-' + Date.now(),
          uid: currentUser.uid,
          username: currentUser.username,
          to_wallet: data.toWallet || '',
          gross_amount: grossWithdraw,
          fee_amount: withdrawFee,
          net_amount: netPayout,
          payment_id: data.paymentId || '',
          txid: data.txid || '',
          network: data.network || 'Pi Testnet',
          created_at: new Date().toISOString()
        };
        const history = getLocalList(STORAGE_KEYS.WITHDRAW_HISTORY);
        history.unshift(payoutRecord);
        localStorage.setItem(STORAGE_KEYS.WITHDRAW_HISTORY, JSON.stringify(history));

        // Deduct withdrawn amount (supports partial withdrawal), record fee profit & update UI
        const remainingBal = Math.max(0, Number((availBal - grossWithdraw).toFixed(6)));
        localStorage.setItem(STORAGE_KEYS.SUB_WALLET, String(remainingBal));
        addDevNetProfit(Math.max(0, Number((withdrawFee - 0.01).toFixed(6))));
        if (inputEl) inputEl.value = '';
        updateSubWalletDisplay();

        if (supabaseClient) {
          await supabaseClient.from('users').update({ withdrawable_balance_pi: remainingBal }).eq('pi_uid', currentUser.uid);
        }

        playScannerBeep();
        speakAccessible(
          isID
            ? `Penarikan bersih ${netPayout.toFixed(2)} Pi telah dikirim ke Pi Wallet Anda.`
            : `Net withdrawal of ${netPayout.toFixed(2)} Pi sent to your Pi Wallet.`
        );
        alert(
          isID
            ? `✅ Penarikan Berhasil Dikirim!\n• Diterima Bersih : ${netPayout.toFixed(4)} π\n• Biaya           : ${withdrawFee.toFixed(4)} π\n• Sisa Saldo      : ${remainingBal.toFixed(4)} π\n• TXID            : ${data.txid || data.paymentId}`
            : `✅ Withdrawal Sent!\n• Net Sent          : ${netPayout.toFixed(4)} π\n• Fee Kept          : ${withdrawFee.toFixed(4)} π\n• Remaining Balance : ${remainingBal.toFixed(4)} π\n• TXID              : ${data.txid || data.paymentId}`
        );
      } catch (err) {
        alert((isID ? 'Pemberitahuan penarikan: ' : 'Withdrawal notice: ') + err.message);
      }
    });
  } catch (err) {
    alert((isID ? 'Pemberitahuan penarikan: ' : 'Withdrawal notice: ') + err.message);
  }
}

function renderRecentTransactions(txs) {
  const container = document.getElementById('recentTxList');
  updateDailyProfitStat();
  updateSubWalletDisplay();

  if (!txs.length) {
    container.innerHTML = '<p class="text-center py-4 text-slate-400">No transactions recorded yet.</p>';
    return;
  }

  container.innerHTML = txs
    .slice(0, 6)
    .map(
      t => `
    <div onclick='openRetailPqcReceipt(${JSON.stringify(t).replace(/'/g, "&#39;")})' class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100 cursor-pointer hover:border-indigo-200">
      <div>
        <p class="font-bold text-slate-800">${t.item_summary}</p>
        <p class="text-[11px] text-slate-500">${t.customer_name} • ${t.payment_method === 'PI_ONCHAIN' ? '⚡ Pi On-Chain' : '📒 Manual Log'} • 🛡️ PQC</p>
      </div>
      <div class="text-right">
        <p class="font-bold ${t.payment_method === 'PI_ONCHAIN' ? 'text-amber-600' : 'text-slate-700'}">${Number(t.amount_pi).toFixed(2)} π</p>
        <p class="text-[10px] ${t.synced ? 'text-emerald-600' : 'text-slate-400'}">${t.synced ? 'Synced' : 'Tap Receipt'}</p>
      </div>
    </div>`
    )
    .join('');
}

// ==========================================
// 5. MICRO-CREDIT & INSTALLMENT CARDS (WITH RECEIPT & LOGS)
// ==========================================
function speakAccessible(text) {
  if (!isSoundEnabled) return;
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = currentLang === 'id' ? 'id-ID' : 'en-US';
    window.speechSynthesis.speak(utter);
  }
}

const COOP_NAME_KEY = 'nusaledger_coop_name_v1';
const STORE_NAME_KEY = 'nusaledger_store_name_v1';

function getCoopHeaderName() {
  return (localStorage.getItem(COOP_NAME_KEY) || '').trim() || (currentLang === 'id' ? 'KOPERASI / PERUSAHAAN ANDA' : 'YOUR COOPERATIVE / COMPANY');
}

function saveCoopHeaderName(val) {
  localStorage.setItem(COOP_NAME_KEY, (val || '').trim());
}

function getStoreHeaderName() {
  return (localStorage.getItem(STORE_NAME_KEY) || '').trim() || 'NUSALEDGER RETAIL POS';
}

function saveStoreHeaderName(val) {
  localStorage.setItem(STORE_NAME_KEY, (val || '').trim());
}

function calcNusaScore(item) {
  const base = 650;
  const logs = Array.isArray(item.payment_logs) ? item.payment_logs : [];
  const progressBonus = item.total_tenor > 0 ? Math.round((item.paid_tenor / item.total_tenor) * 180) : 0;
  const onChainBonus = logs.filter(l => l.method === 'PI_ONCHAIN').length * 10;
  const isOverdue = item.status === 'ACTIVE' && item.next_due_date && new Date(item.next_due_date).getTime() < Date.now();
  const penalty = isOverdue ? 80 : 0;
  return Math.max(300, Math.min(850, base + progressBonus + onChainBonus - penalty));
}

function getNusaScoreBadge(score) {
  if (score >= 760) return { label: `NusaScore ${score} (Prima)`, cls: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40' };
  if (score >= 650) return { label: `NusaScore ${score} (Baik)`, cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' };
  return { label: `NusaScore ${score} (Perhatian)`, cls: 'bg-rose-500/20 text-rose-400 border-rose-500/40' };
}

function calcNextDue(freq) {
  const days = freq === 'MONTHLY' ? 30 : freq === 'WEEKLY' ? 7 : 1;
  return new Date(Date.now() + days * 86400000).toISOString();
}

function addInstallmentCard() {
  const name = document.getElementById('credName').value.trim();
  const biz = document.getElementById('credBiz').value.trim();
  const principal = parseFloat(document.getElementById('credPrincipal').value);
  const tenor = parseInt(document.getElementById('credTenor').value, 10);
  const freq = document.getElementById('credFreq').value;
  const collateral = (document.getElementById('credCollateral')?.value || '').trim();

  if (!name || !principal || !tenor) return alert('Lengkapi nama anggota, total Pi, dan tenor.');

  const list = getLocalList(STORAGE_KEYS.CREDIT);
  const newCard = {
    id: 'CR-' + Date.now(),
    borrower_name: name,
    business_type: biz || 'Usaha Mikro',
    collateral: collateral || '-',
    principal_pi: principal,
    paid_pi: 0,
    total_tenor: tenor,
    paid_tenor: 0,
    frequency: freq,
    next_due_date: calcNextDue(freq),
    payment_logs: [],
    status: 'ACTIVE',
    updated_at: new Date().toISOString(),
    synced: false
  };

  list.unshift(newCard);
  saveLocalList(STORAGE_KEYS.CREDIT, list);
  document.getElementById('credName').value = '';
  document.getElementById('credBiz').value = '';
  document.getElementById('credPrincipal').value = '';
  document.getElementById('credTenor').value = '';
  if (document.getElementById('credCollateral')) document.getElementById('credCollateral').value = '';
  speakAccessible(`Kartu angsuran dibuat untuk ${name}, total ${principal} Pi.`);
}

function recordInstallmentPayment(id, { isFullPayoff = false, method = 'MANUAL', txid = null } = {}) {
  const list = getLocalList(STORAGE_KEYS.CREDIT);
  const item = list.find(c => c.id === id);
  if (!item || item.status === 'PAID_OFF') return;

  if (!Array.isArray(item.payment_logs)) item.payment_logs = [];

  const remainingPi = Number(Math.max(0, item.principal_pi - item.paid_pi).toFixed(4));
  const stepAmount = isFullPayoff
    ? remainingPi
    : Number(Math.min(remainingPi, item.principal_pi / item.total_tenor).toFixed(4));

  item.paid_tenor = isFullPayoff ? item.total_tenor : Math.min(item.total_tenor, item.paid_tenor + 1);
  item.paid_pi = Number(Math.min(item.principal_pi, item.paid_pi + stepAmount).toFixed(4));
  item.status = item.paid_tenor >= item.total_tenor || item.paid_pi >= item.principal_pi ? 'PAID_OFF' : 'ACTIVE';
  item.next_due_date = item.status === 'PAID_OFF' ? null : calcNextDue(item.frequency);
  item.updated_at = new Date().toISOString();
  item.synced = false;

  item.payment_logs.unshift({
    seq: item.paid_tenor,
    amount_pi: stepAmount,
    paid_at: new Date().toISOString(),
    method,
    txid,
    note: isFullPayoff ? 'Pelunasan Penuh' : `Angsuran #${item.paid_tenor}`
  });

  saveLocalList(STORAGE_KEYS.CREDIT, list);
  speakAccessible(`Tercatat ${stepAmount} Pi untuk ${item.borrower_name}. Sisa ${Math.max(0, item.principal_pi - item.paid_pi).toFixed(2)} Pi.`);
  openCreditReceiptModal(item.id);
}

function payOneInstallment(id, isFullPayoff = false) {
  recordInstallmentPayment(id, { isFullPayoff, method: 'MANUAL' });
}

function payInstallmentWithPi(id, isFullPayoff = false) {
  const list = getLocalList(STORAGE_KEYS.CREDIT);
  const item = list.find(c => c.id === id);
  if (!item || item.status === 'PAID_OFF') return;

  const remainingPi = Number(Math.max(0, item.principal_pi - item.paid_pi).toFixed(4));
  const amount = isFullPayoff
    ? remainingPi
    : Number(Math.min(remainingPi, item.principal_pi / item.total_tenor).toFixed(4));

  executePiPayment({
    amount,
    memo: `${getCoopHeaderName()} - Angsuran ${item.borrower_name} (${item.id})`,
    metadata: { type: 'CREDIT_INSTALLMENT', cardId: item.id, isFullPayoff },
    onSuccess: async (paymentId, txid) => {
      recordInstallmentPayment(id, { isFullPayoff, method: 'PI_ONCHAIN', txid });
      await syncToCloud();
    }
  });
}

function openCreditReceiptModal(id) {
  const list = getLocalList(STORAGE_KEYS.CREDIT);
  const item = list.find(c => c.id === id);
  if (!item) return;

  const coopName = getCoopHeaderName();
  const remaining = Number(Math.max(0, item.principal_pi - item.paid_pi).toFixed(4));
  const logs = Array.isArray(item.payment_logs) ? item.payment_logs : [];
  const lastLog = logs[0];
  const score = calcNusaScore(item);

 const isID = currentLang === 'id';
  document.getElementById('creditReceiptSummary').innerHTML = `
    <div class="text-center border-b border-dashed border-slate-300 pb-2.5 mb-2.5">
      <p class="text-sm font-extrabold tracking-wide text-indigo-950 uppercase">${coopName}</p>
      <p class="text-[10px] font-semibold text-slate-500 mt-0.5">${isID ? 'BUKTI PEMBAYARAN ANGSURAN RESMI' : 'OFFICIAL INSTALLMENT PAYMENT RECEIPT'}</p>
    </div>
    <div class="space-y-1 text-[11px]">
      <div class="flex justify-between"><span class="text-slate-500">Card ID</span><span class="font-bold font-mono">${item.id}</span></div>
      <div class="flex justify-between"><span class="text-slate-500">${isID ? 'Anggota' : 'Member'}</span><span class="font-bold">${item.borrower_name}</span></div>
      <div class="flex justify-between"><span class="text-slate-500">${isID ? 'Unit Usaha' : 'Business Unit'}</span><span>${item.business_type}</span></div>
      <div class="flex justify-between"><span class="text-slate-500">${isID ? 'Agunan' : 'Collateral'}</span><span>${item.collateral || '-'}</span></div>
      <div class="flex justify-between"><span class="text-slate-500">NusaScore</span><span class="font-bold">${score} / 850</span></div>
      <div class="flex justify-between"><span class="text-slate-500">${isID ? 'Progres' : 'Progress'}</span><span class="font-bold">${item.paid_tenor} / ${item.total_tenor} (${item.frequency})</span></div>
      <div class="flex justify-between border-t border-slate-200 pt-1.5 mt-1.5"><span class="text-slate-500">${isID ? 'Total Terbayar' : 'Total Paid'}</span><span class="font-bold text-emerald-700">${item.paid_pi} π</span></div>
      <div class="flex justify-between"><span class="text-slate-500">${isID ? 'Sisa Kewajiban' : 'Remaining'}</span><span class="font-extrabold text-amber-700">${remaining} π</span></div>
      <div class="flex justify-between"><span class="text-slate-500">${isID ? 'Bayar Terakhir' : 'Last Payment'}</span><span>${lastLog ? `${lastLog.amount_pi} π` : '-'}</span></div>
      <div class="flex justify-between"><span class="text-slate-500">Status</span><span class="font-extrabold ${item.status === 'PAID_OFF' ? 'text-emerald-600' : 'text-indigo-900'}">${item.status}</span></div>
    </div>
    <div class="text-center border-t border-dashed border-slate-300 pt-2 mt-2.5">
      <p class="text-[9px] text-slate-400">${isID ? 'Otorisasi Mesin Sistem:' : 'Authorized System Engine:'}</p>
      <p class="text-[10px] font-extrabold text-indigo-900 tracking-wide">NusaLedger Web3 Engine</p>
    </div>
  `;

  document.getElementById('creditLogsContainer').innerHTML = logs.length
    ? logs.map(l => `<div class="flex justify-between border-b border-slate-200/70 pb-1"><span>#${l.seq} • ${l.method === 'PI_ONCHAIN' ? '⚡ Pi' : '📒'} • ${new Date(l.paid_at).toLocaleDateString()}</span><span class="font-bold text-emerald-700">+${l.amount_pi} π</span></div>`).join('')
    : '<p class="text-slate-400">Belum ada riwayat pembayaran.</p>';

 document.getElementById('creditReceiptActions').innerHTML = `
    <button onclick="shareCreditReceiptText('${item.id}')" class="py-2.5 px-3 rounded-xl bg-indigo-900 text-white font-bold text-xs">
      ${isID ? '📤 Share Struk' : '📤 Share Receipt'}
    </button>
    <button onclick="copyCreditReceiptText('${item.id}')" class="py-2.5 px-3 rounded-xl bg-emerald-600 text-white font-bold text-xs">
      ${isID ? '📋 Copy Teks' : '📋 Copy Text'}
    </button>
  `;

  document.getElementById('creditReceiptModal').classList.remove('hidden');
}

function closeCreditModal() {
  document.getElementById('creditReceiptModal').classList.add('hidden');
}

function getCreditReceiptFormattedText(id) {
  const item = getLocalList(STORAGE_KEYS.CREDIT).find(c => c.id === id);
  if (!item) return null;
  const coopName = getCoopHeaderName();
  const remaining = Number(Math.max(0, item.principal_pi - item.paid_pi).toFixed(4));
  const score = calcNusaScore(item);
  const isID = currentLang === 'id';

  return isID
    ? [
        `================================`,
        `  ${coopName.toUpperCase()}`,
        `  STRUK PEMBAYARAN ANGSURAN`,
        `================================`,
        `Card ID   : ${item.id}`,
        `Anggota   : ${item.borrower_name} (${item.business_type})`,
        `Agunan    : ${item.collateral || '-'}`,
        `NusaScore : ${score} / 850`,
        `Progres   : ${item.paid_tenor}/${item.total_tenor} (${item.frequency})`,
        `Terbayar  : ${item.paid_pi} Pi`,
        `Sisa      : ${remaining} Pi`,
        `Status    : ${item.status}`,
        `Tanggal   : ${new Date().toLocaleString()}`,
        `--------------------------------`,
        `Otoritas Sistem: NusaLedger Web3`,
        `================================`
      ].join('\n')
    : [
        `================================`,
        `  ${coopName.toUpperCase()}`,
        `  INSTALLMENT PAYMENT RECEIPT`,
        `================================`,
        `Card ID    : ${item.id}`,
        `Member     : ${item.borrower_name} (${item.business_type})`,
        `Collateral : ${item.collateral || '-'}`,
        `NusaScore  : ${score} / 850`,
        `Progress   : ${item.paid_tenor}/${item.total_tenor} (${item.frequency})`,
        `Total Paid : ${item.paid_pi} Pi`,
        `Remaining  : ${remaining} Pi`,
        `Status     : ${item.status}`,
        `Date       : ${new Date().toLocaleString()}`,
        `--------------------------------`,
        `Authorized Engine: NusaLedger Web3`,
        `================================`
      ].join('\n');
}

function copyCreditReceiptText(id) {
  const text = getCreditReceiptFormattedText(id);
  if (!text) return;
  const isID = currentLang === 'id';
  navigator.clipboard.writeText(text).then(() => {
    alert(
      isID
        ? 'Struk angsuran disalin! Siap dikirim ke anggota.'
        : 'Installment receipt copied! Ready to send to member.'
    );
  });
}

async function shareCreditReceiptText(id) {
  const text = getCreditReceiptFormattedText(id);
  if (!text) return;
  const isID = currentLang === 'id';
  if (navigator.share) {
    try {
      await navigator.share({
        title: `${getCoopHeaderName()} - ${isID ? 'Struk Angsuran' : 'Installment Receipt'}`,
        text
      });
      return;
    } catch (e) {
      // Fallback to copy
    }
  }
  copyCreditReceiptText(id);
}

let _nlConfirmCallback = null;

function showNlConfirm(message, onConfirm) {
  const modal = document.getElementById('nlConfirmModal');
  const msgEl = document.getElementById('nlConfirmMessage');
  const cancelBtn = document.getElementById('nlConfirmCancelBtn');
  const okBtn = document.getElementById('nlConfirmOkBtn');
  const isID = currentLang === 'id';

  if (modal && msgEl) {
    msgEl.innerText = String(message ?? '');
    if (cancelBtn) cancelBtn.innerText = isID ? 'Batal' : 'Cancel';
    if (okBtn) okBtn.innerText = isID ? 'Ya, Hapus' : 'OK';
    _nlConfirmCallback = onConfirm;
    modal.classList.remove('hidden');
  } else {
    if (confirm(message) && onConfirm) onConfirm();
  }
}

function resolveNlConfirm(accepted) {
  const modal = document.getElementById('nlConfirmModal');
  if (modal) modal.classList.add('hidden');
  if (accepted && typeof _nlConfirmCallback === 'function') {
    _nlConfirmCallback();
  }
  _nlConfirmCallback = null;
}

function deleteInstallmentCard(id) {
  const list = getLocalList(STORAGE_KEYS.CREDIT);
  const item = list.find(c => c.id === id);
  if (!item) return;

  const isID = currentLang === 'id';
  const msg = isID
    ? `Hapus kartu angsuran lunas milik "${item.borrower_name}" (${item.id}) dari daftar?`
    : `Delete paid-off installment card for "${item.borrower_name}" (${item.id})?`;

  showNlConfirm(msg, () => {
    const updated = list.filter(c => c.id !== id);
    saveLocalList(STORAGE_KEYS.CREDIT, updated);
  });
}

function renderInstallmentCards(list) {
  const coopInput = document.getElementById('coopNameInput');
  if (coopInput && !coopInput.value) {
    coopInput.value = localStorage.getItem(COOP_NAME_KEY) || '';
  }

  const container = document.getElementById('installmentList');
  if (!list.length) {
    container.innerHTML = '<p class="text-xs text-slate-400 text-center py-4">Belum ada kartu angsuran aktif.</p>';
    return;
  }

  container.innerHTML = list.map(c => {
    const pct = Math.min(100, Math.round((c.paid_tenor / c.total_tenor) * 100));
    const isOverdue = c.status === 'ACTIVE' && c.next_due_date && new Date(c.next_due_date).getTime() < Date.now();
    const score = calcNusaScore(c);
    const scoreBadge = getNusaScoreBadge(score);
    return `
      <div class="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm space-y-2.5">
        <div onclick="openCreditReceiptModal('${c.id}')" class="flex justify-between items-start cursor-pointer gap-2">
          <div>
            <h4 class="text-sm font-bold text-slate-900 underline decoration-indigo-200">${c.borrower_name}</h4>
            <p class="text-[11px] text-slate-500">${c.business_type} • ${c.frequency}</p>
            ${c.collateral && c.collateral !== '-' ? `<p class="text-[10px] text-amber-400 mt-0.5">🔒 Agunan: ${c.collateral}</p>` : ''}
          </div>
          <div class="text-right space-y-1 shrink-0">
            <span class="px-2 py-0.5 text-[10px] font-bold rounded-full ${c.status === 'PAID_OFF' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}">
              ${c.paid_tenor}/${c.total_tenor} Paid
            </span>
            <p class="text-[10px] font-bold px-2 py-0.5 rounded border ${scoreBadge.cls}">${scoreBadge.label}</p>
            ${isOverdue ? '<p class="text-[10px] font-bold text-rose-500">⚠️ Jatuh Tempo</p>' : ''}
          </div>
        </div>
        <div onclick="openCreditReceiptModal('${c.id}')" class="w-full bg-slate-100 h-2 rounded-full overflow-hidden cursor-pointer">
          <div class="bg-indigo-900 h-full transition-all" style="width:${pct}%"></div>
        </div>
        <div class="flex flex-wrap justify-between items-center text-xs pt-1 gap-2">
          <button onclick="openCreditReceiptModal('${c.id}')" class="text-slate-600 text-left">
            Terbayar: <strong>${c.paid_pi}</strong> / ${c.principal_pi} π <span class="text-[10px] text-indigo-700 block">Ketuk untuk Struk &amp; Log</span>
          </button>
          ${
            c.status !== 'PAID_OFF'
              ? `<div class="flex gap-1.5">
                  <button onclick="payInstallmentWithPi('${c.id}', false)" class="px-2.5 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-extrabold text-[11px]">⚡ Bayar Pi</button>
                  <button onclick="payOneInstallment('${c.id}', false)" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold text-[11px]">+1 Manual</button>
                  <button onclick="payOneInstallment('${c.id}', true)" class="px-2 py-1.5 rounded-lg bg-slate-800 text-white font-semibold text-[11px]">Lunas</button>
                </div>`
             : `<div class="flex items-center gap-2">
                  <span class="text-emerald-500 font-bold">${currentLang === 'id' ? 'Lunas ✓' : 'Paid Off ✓'}</span>
                  <button onclick="deleteInstallmentCard('${c.id}')" class="px-2.5 py-1.5 rounded-lg bg-rose-600/20 text-rose-400 hover:bg-rose-600/30 font-bold text-[11px]">
                    🗑️ ${currentLang === 'id' ? 'Hapus' : 'Delete'}
                  </button>
                </div>`
          }
        </div>
      </div>
    `;
  }).join('');
}

// ==========================================
// 6. MULTI-MEDIA CLIENT-SIDE COMPRESSION (PHOTO, VIDEO, AUDIO/MUSIC)
// ==========================================
async function compressImageToWebP(file) {
  const img = new Image();
  img.src = URL.createObjectURL(file);
  await new Promise(resolve => (img.onload = resolve));

  const maxDim = 900;
  let { width, height } = img;
  if (width > maxDim || height > maxDim) {
    if (width > height) {
      height = Math.round((height * maxDim) / width);
      width = maxDim;
    } else {
      width = Math.round((width * maxDim) / height);
      height = maxDim;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d').drawImage(img, 0, 0, width, height);

  let quality = 0.76;
  let blob = await new Promise(res => canvas.toBlob(res, 'image/webp', quality));
  while (blob && blob.size > 115 * 1024 && quality > 0.3) {
    quality -= 0.1;
    blob = await new Promise(res => canvas.toBlob(res, 'image/webp', quality));
  }
  return blob;
}

async function handleMediaCompress(event) {
  const files = Array.from(event.target.files || []).slice(0, 3);
  if (!files.length) return;

  const statusEl = document.getElementById('compressStatus');
  const galleryEl = document.getElementById('mediaPreviewGallery');
  statusEl.classList.remove('hidden');
  galleryEl.innerHTML = '';
  galleryEl.classList.remove('hidden');
  compressedMediaQueue = [];

  let totalBefore = 0;
  let totalAfter = 0;

  for (const file of files) {
    totalBefore += file.size;
    if (file.type.startsWith('image/')) {
      const blob = await compressImageToWebP(file);
      totalAfter += blob.size;
      compressedMediaQueue.push({ blob, type: 'image/webp', ext: 'webp', name: file.name });
      const img = document.createElement('img');
      img.src = URL.createObjectURL(blob);
      img.className = 'w-20 h-20 rounded-xl object-cover border border-slate-200 shrink-0';
      galleryEl.appendChild(img);
    } else if (file.type.startsWith('video/') || file.type.startsWith('audio/')) {
      if (file.size > 500 * 1024) {
        alert(`File "${file.name}" exceeds 500 KB limit. Please use a shorter clip/track.`);
        continue;
      }
      totalAfter += file.size;
      const ext = file.type.startsWith('audio/') ? 'mp3' : 'mp4';
      compressedMediaQueue.push({ blob: file, type: file.type, ext, name: file.name });
      const badge = document.createElement('div');
      badge.className = 'w-24 h-20 rounded-xl bg-indigo-950 text-white flex flex-col items-center justify-center p-2 text-[10px] text-center shrink-0';
      badge.innerHTML = `<span class="text-base">${file.type.startsWith('audio/') ? '🎵' : '🎬'}</span><span class="truncate w-full mt-1">${file.name}</span>`;
      galleryEl.appendChild(badge);
    }
  }

  if (!compressedMediaQueue.length) {
    event.target.value = '';
    statusEl.innerText = 'No valid files selected.';
    return;
  }

  statusEl.innerText = `${compressedMediaQueue.length} file(s) ready: ${(totalBefore / 1024).toFixed(0)} KB → ${(totalAfter / 1024).toFixed(1)} KB`;
}

// ==========================================
// 7. P2P AUCTION MODULE (MULTI-MEDIA, ANTI-SNIPING & BUY IT NOW)
// ==========================================
function toggleAuctionView(view) {
  const isBoard = view === 'board';
  document.getElementById('auctionBoardView').classList.toggle('hidden', !isBoard);
  document.getElementById('auctionCreateView').classList.toggle('hidden', isBoard);
  document.getElementById('subAucBoardBtn').className = isBoard
    ? 'flex-1 py-2 rounded-lg bg-white text-indigo-900 shadow-sm'
    : 'flex-1 py-2 rounded-lg text-slate-600';
  document.getElementById('subAucCreateBtn').className = !isBoard
    ? 'flex-1 py-2 rounded-lg bg-white text-indigo-900 shadow-sm'
    : 'flex-1 py-2 rounded-lg text-slate-600';
}

function setAuctionFilter(filter) {
  currentAuctionFilter = filter;
  document.querySelectorAll('.auc-flt').forEach(btn => {
    const active = btn.id === `flt-${filter}`;
    btn.className = active
      ? 'auc-flt px-2.5 py-1 rounded-lg bg-indigo-900 text-white'
      : 'auc-flt px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-600';
  });
  loadPublicAuctions();
}

async function publishAuctionWithPi() {
  if (!currentUser) return alert('Please connect your Pi account first.');
  if (!document.getElementById('aucAgreeTerms').checked) {
    return alert('You must agree to the P2P Auction Terms before listing.');
  }

  const title = document.getElementById('aucTitle').value.trim();
  const desc = document.getElementById('aucDesc').value.trim();
  const category = document.getElementById('aucCategory').value;
  const durationHours = parseInt(document.getElementById('aucDuration').value, 10);
  const startPrice = parseFloat(document.getElementById('aucStartPrice').value);
  const stepPrice = parseFloat(document.getElementById('aucStepPrice').value);
  const buyNowRaw = parseFloat(document.getElementById('aucBuyNowPrice').value);
  const buyNowPrice = !isNaN(buyNowRaw) && buyNowRaw > startPrice ? buyNowRaw : null;
  const contact = document.getElementById('aucContact').value.trim() || `@${currentUser.username}`;

  if (!title || !desc || !compressedMediaQueue.length) {
    return alert('Please upload media (photo/video/audio), title, and description.');
  }

  executePiPayment({
    amount: 3.14,
    memo: `NusaLedger P2P Auction Listing: ${title}`,
    metadata: { type: 'AUCTION_LISTING', title },
    onSuccess: async (paymentId, txid) => {
      try {
        const uploadedGallery = [];
        for (let i = 0; i < compressedMediaQueue.length; i++) {
          const item = compressedMediaQueue[i];
          const filePath = `${currentUser.uid}/${Date.now()}_${i}.${item.ext}`;
          const { error: uploadErr } = await supabaseClient.storage
            .from('auction-media')
            .upload(filePath, item.blob, { contentType: item.type });
          if (uploadErr) throw uploadErr;

          const { data: pub } = supabaseClient.storage.from('auction-media').getPublicUrl(filePath);
          uploadedGallery.push({ url: pub.publicUrl, type: item.type, name: item.name });
        }

        const primary = uploadedGallery[0];
        const endsAt = new Date(Date.now() + durationHours * 3600 * 1000).toISOString();

        const { error: dbErr } = await supabaseClient.from('auctions').insert({
          seller_uid: currentUser.uid,
          seller_username: currentUser.username,
          title,
          category,
          description: desc,
          contact_handle: contact,
          media_url: primary.url,
          media_type: primary.type,
          media_gallery: uploadedGallery,
          starting_price_pi: startPrice,
          bid_increment_pi: stepPrice,
          current_bid_pi: startPrice,
          buy_now_price_pi: buyNowPrice,
          listing_payment_id: paymentId,
          listing_txid: txid,
          ends_at: endsAt
        });

        if (dbErr) throw dbErr;

        addDevNetProfit(3.14);
        alert('Multi-media P2P Auction published live!');
        compressedMediaQueue = [];
        toggleAuctionView('board');
        loadPublicAuctions();
      } catch (err) {
        alert('Error saving auction after payment: ' + err.message);
      }
    }
  });
}

function renderAuctionMediaBlock(auc) {
  const gallery = Array.isArray(auc.media_gallery) && auc.media_gallery.length
    ? auc.media_gallery
    : [{ url: auc.media_url, type: auc.media_type }];

  if (gallery.length === 1) {
    const m = gallery[0];
    if (m.type.startsWith('audio/')) {
      return `
        <div class="bg-gradient-to-r from-indigo-950 to-purple-900 p-4 text-white space-y-2">
          <div class="flex items-center gap-2 text-xs font-bold text-amber-300">
            <span>🎵</span><span>Audio / Music Track Lot</span>
          </div>
          <audio src="${m.url}" controls class="w-full h-9"></audio>
        </div>`;
    }
    if (m.type.startsWith('video/')) {
      return `<video src="${m.url}" controls class="w-full h-44 object-cover bg-black"></video>`;
    }
    return `<img src="${m.url}" alt="${auc.title}" class="w-full h-44 object-cover" />`;
  }

  return `
    <div class="flex overflow-x-auto snap-x snap-mandatory bg-slate-900">
      ${gallery
        .map((m, idx) => {
          if (m.type.startsWith('audio/')) {
            return `<div class="w-full shrink-0 snap-center p-4 bg-indigo-950 text-white flex flex-col justify-center"><p class="text-xs font-bold text-amber-300 mb-2">🎵 Track ${idx + 1}</p><audio src="${m.url}" controls class="w-full h-9"></audio></div>`;
          }
          if (m.type.startsWith('video/')) {
            return `<video src="${m.url}" controls class="w-full h-44 shrink-0 snap-center object-cover"></video>`;
          }
          return `<div class="relative w-full shrink-0 snap-center"><img src="${m.url}" class="w-full h-44 object-cover" /><span class="absolute bottom-2 right-2 bg-black/70 text-white text-[10px] px-2 py-0.5 rounded-full">${idx + 1}/${gallery.length}</span></div>`;
        })
        .join('')}
    </div>`;
}

async function loadPublicAuctions() {
  const feed = document.getElementById('auctionFeed');
  if (!supabaseClient) return;
  if (feed) {
    feed.innerHTML = '<p class="text-xs text-indigo-700 font-semibold text-center py-6 animate-pulse">↻ Syncing live P2P auctions...</p>';
  }

  const { data, error } = await supabaseClient
    .from('auctions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(25);

  if (error || !data || !data.length) {
    feed.innerHTML = '<p class="text-xs text-slate-400 text-center py-6">No P2P auctions posted yet.</p>';
    return;
  }

 const filtered = data.filter(auc => {
    const isEnded = auc.status === 'ENDED' || new Date(auc.ends_at).getTime() <= Date.now();
    if (currentAuctionFilter === 'LIVE') return !isEnded;
    if (currentAuctionFilter === 'ENDED') return isEnded;
    if (currentAuctionFilter === 'NFT_DIGITAL') return !isEnded && auc.category === 'NFT_DIGITAL';
    if (currentAuctionFilter === 'AUDIO_MUSIC') return !isEnded && auc.category === 'AUDIO_MUSIC';
    return !isEnded; // Tab All hanya menampilkan lelang yang masih aktif agar layar tetap bersih
  });

  if (!filtered.length) {
    feed.innerHTML = '<p class="text-xs text-slate-400 text-center py-6">No auctions match this filter.</p>';
    return;
  }

  feed.innerHTML = filtered
    .map(auc => {
      const msLeft = new Date(auc.ends_at).getTime() - Date.now();
      const isEnded = auc.status === 'ENDED' || msLeft <= 0;
      const minsLeft = Math.max(0, Math.ceil(msLeft / 60000));
      const nextBid = Number((Number(auc.current_bid_pi) + Number(auc.bid_increment_pi)).toFixed(4));
      const catLabel =
        auc.category === 'NFT_DIGITAL' ? 'NFT / Digital' : auc.category === 'AUDIO_MUSIC' ? 'Music / Audio' : 'Physical';

      return `
      <div class="bg-white rounded-2xl overflow-hidden border border-slate-200 shadow-sm">
        ${renderAuctionMediaBlock(auc)}
        <div class="p-4 space-y-2.5">
          <div class="flex justify-between items-start gap-2">
            <div>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-50 text-indigo-800">${catLabel}</span>
              <span class="text-[10px] font-semibold text-emerald-700 ml-1">✓ Verified Seller</span>
              <h4 class="text-sm font-bold text-slate-900 mt-1">${auc.title}</h4>
            </div>
            <span class="text-[10px] font-bold px-2 py-1 rounded-lg ${isEnded ? 'bg-slate-200 text-slate-700' : 'bg-emerald-100 text-emerald-800'}">
              ${isEnded ? 'ENDED' : `${minsLeft}m left`}
            </span>
          </div>
          <p class="text-xs text-slate-600">${auc.description}</p>
          <div class="bg-slate-50 p-2.5 rounded-xl flex justify-between items-center text-xs">
            <div>
              <p class="text-[10px] text-slate-400">Current Bid</p>
              <p class="font-extrabold text-amber-600 text-sm">${Number(auc.current_bid_pi).toFixed(2)} π</p>
            </div>
            <div class="text-right">
              <p class="text-[10px] text-slate-400">Leader / Seller</p>
              <p class="font-semibold text-slate-700">${auc.highest_bidder_username ? '@' + auc.highest_bidder_username : 'No bids'} • ${auc.contact_handle}</p>
            </div>
          </div>
          ${
            !isEnded
              ? `<div class="grid ${auc.buy_now_price_pi ? 'grid-cols-2' : 'grid-cols-1'} gap-2">
                  <button onclick="placeP2PBid('${auc.id}', ${nextBid}, '${auc.ends_at}')" class="py-2.5 px-2 rounded-xl bg-indigo-900 hover:bg-indigo-950 text-white font-bold text-xs">
                    Bid ${nextBid} π
                  </button>
                  ${
                    auc.buy_now_price_pi
                      ? `<button onclick="buyItNowAuction('${auc.id}', ${auc.buy_now_price_pi})" class="py-2.5 px-2 rounded-xl bg-amber-500 text-slate-950 font-extrabold text-xs">
                          ⚡ Buy Now (${auc.buy_now_price_pi} π)
                        </button>`
                      : ''
                  }
                </div>`
              : `<button onclick='openWinnerReceiptModal(${JSON.stringify(auc).replace(/'/g, "&#39;")})' class="w-full py-2.5 rounded-xl bg-amber-500 text-slate-950 font-extrabold text-xs">
                  🏆 View & Download Winner Receipt
                </button>`
          }
        </div>
      </div>`;
    })
    .join('');
}

async function placeP2PBid(auctionId, bidAmount, currentEndsAt) {
  if (!currentUser) return alert('Please connect your Pi account to place a bid.');

  // Anti-Sniping: if < 2 minutes left, auto-extend by +2 minutes
  const endMs = new Date(currentEndsAt).getTime();
  const remainingMs = endMs - Date.now();
  let updatedEndsAt = currentEndsAt;
  let extendedNotice = '';

  if (remainingMs > 0 && remainingMs <= 120000) {
    updatedEndsAt = new Date(Date.now() + 120000).toISOString();
    extendedNotice = ' (Anti-Sniping: timer extended +2 mins!)';
  }

  const { error } = await supabaseClient
    .from('auctions')
    .update({
      current_bid_pi: bidAmount,
      highest_bidder_uid: currentUser.uid,
      highest_bidder_username: currentUser.username,
      ends_at: updatedEndsAt
    })
    .eq('id', auctionId);

  if (error) return alert('Bid failed: ' + error.message);
  speakAccessible(`Bid of ${bidAmount} Pi placed successfully.`);
  alert(`Bid of ${bidAmount} π recorded!${extendedNotice}`);
  loadPublicAuctions();
}

async function buyItNowAuction(auctionId, buyNowPrice) {
  if (!currentUser) return alert('Please connect your Pi account first.');
  if (!confirm(`Confirm Buy It Now at ${buyNowPrice} π? You will immediately win this P2P auction and settle directly with the seller.`)) return;

  const { error } = await supabaseClient
    .from('auctions')
    .update({
      current_bid_pi: buyNowPrice,
      highest_bidder_uid: currentUser.uid,
      highest_bidder_username: currentUser.username,
      status: 'ENDED',
      ends_at: new Date().toISOString()
    })
    .eq('id', auctionId);

  if (error) return alert('Buy It Now failed: ' + error.message);
  speakAccessible(`Congratulations! You won the auction via Buy It Now at ${buyNowPrice} Pi.`);
  alert(`Congratulations! You won via Buy It Now (${buyNowPrice} π). Open Winner Receipt to contact seller.`);
  loadPublicAuctions();
}

function openWinnerReceiptModal(auc) {
  const modal = document.getElementById('receiptModal');
  const content = document.getElementById('receiptContent');
  const actions = document.getElementById('receiptActionArea');

  const winnerName = auc.highest_bidder_username ? `@${auc.highest_bidder_username}` : 'No Winner';
  const pinetShareUrl = `https://nusaledger6935.pinet.com/?auction_receipt=${auc.id}`;

  content.innerHTML = `
    <p><strong>AUCTION ID:</strong> ${auc.id.slice(0, 8).toUpperCase()}</p>
    <p><strong>ITEM:</strong> ${auc.title}</p>
    <p><strong>SELLER CONTACT:</strong> ${auc.contact_handle}</p>
    <p><strong>WINNER:</strong> ${winnerName}</p>
    <p><strong>WINNING BID:</strong> ${auc.current_bid_pi} π</p>
    <p><strong>LISTING TXID:</strong> ${(auc.listing_txid || 'VERIFIED').slice(0, 14)}...</p>
    <p class="text-[10px] text-slate-500 pt-1">P2P Direct Settlement Required with Seller.</p>
  `;

  if (auc.receipt_unlocked) {
    actions.innerHTML = `
      <div class="grid grid-cols-2 gap-2">
        <button onclick='shareAuctionReceiptText(${JSON.stringify(auc).replace(/'/g, "&#39;")})' class="py-2.5 px-3 rounded-xl bg-indigo-900 text-white font-bold text-xs">
          📤 Share Receipt
        </button>
        <button onclick='copyAuctionReceiptText(${JSON.stringify(auc).replace(/'/g, "&#39;")})' class="py-2.5 px-3 rounded-xl bg-emerald-600 text-white font-bold text-xs">
          📋 Copy Text
        </button>
      </div>
      <div class="pt-1">
        <div class="flex items-center justify-between mb-1">
          <p class="text-[10px] text-slate-500">Direct PiNet Receipt Link:</p>
          <button onclick="copyPinetReceiptUrl('${pinetShareUrl}')" class="text-[10px] font-bold text-indigo-800 underline">Copy Link</button>
        </div>
        <input type="text" readonly value="${pinetShareUrl}" onclick="copyPinetReceiptUrl('${pinetShareUrl}')" class="w-full px-2.5 py-1.5 text-[11px] bg-slate-100 border border-slate-300 rounded-lg font-mono text-slate-700" />
      </div>
    `;
  } else {
    actions.innerHTML = `
      <button onclick='unlockReceiptWithPi(${JSON.stringify(auc).replace(/'/g, "&#39;")})' class="w-full py-2.5 rounded-xl bg-amber-500 text-slate-950 font-extrabold text-xs">
        Pay 0.50 π to Unlock Official Receipt
      </button>
    `;
  }

  modal.classList.remove('hidden');
}

function closeReceiptModal() {
  document.getElementById('receiptModal').classList.add('hidden');
}

function getAuctionReceiptFormattedText(auc) {
  const winnerName = auc.highest_bidder_username ? `@${auc.highest_bidder_username}` : 'No Winner';
  const pinetShareUrl = `https://nusaledger6935.pinet.com/?auction_receipt=${auc.id}`;
  return [
    `=== NUSALEDGER P2P AUCTION RECEIPT ===`,
    `Auction ID : ${auc.id.slice(0, 8).toUpperCase()}`,
    `Item       : ${auc.title}`,
    `Seller     : ${auc.contact_handle}`,
    `Winner     : ${winnerName}`,
    `Winning Bid: ${auc.current_bid_pi} Pi`,
    `Receipt TX : ${auc.receipt_txid || 'ON-CHAIN-VERIFIED'}`,
    `Verify Link: ${pinetShareUrl}`,
    `Strictly P2P Direct Handover & Settlement.`
  ].join('\n');
}

function copyAuctionReceiptText(auc) {
  const txt = getAuctionReceiptFormattedText(auc);
  navigator.clipboard.writeText(txt).then(() => alert('✅ Winner receipt copied! Ready to send to seller/winner.'));
}

async function shareAuctionReceiptText(auc) {
  const txt = getAuctionReceiptFormattedText(auc);
  if (navigator.share) {
    try {
      await navigator.share({
        title: `NusaLedger Winner Receipt - ${auc.title}`,
        text: txt
      });
      return;
    } catch (e) {
      // Fallback to copy
    }
  }
  copyAuctionReceiptText(auc);
}

function copyPinetReceiptUrl(url) {
  navigator.clipboard.writeText(url).then(() => alert('✅ PiNet receipt link copied!'));
}

function unlockReceiptWithPi(auc) {
  executePiPayment({
    amount: 0.5,
    memo: `NusaLedger Winner Receipt: ${auc.title}`,
    metadata: { type: 'RECEIPT_DOWNLOAD', auctionId: auc.id },
    onSuccess: async (paymentId, txid) => {
      await supabaseClient
        .from('auctions')
        .update({ receipt_unlocked: true, receipt_txid: txid })
        .eq('id', auc.id);

      addDevNetProfit(0.5);
      auc.receipt_unlocked = true;
      auc.receipt_txid = txid;
      openWinnerReceiptModal(auc);
    }
  });
}

// ==========================================
// 8. NAVIGATION & BILINGUAL HELPER
// ==========================================
function switchTab(tabName) {
  ['dashboard', 'pos', 'credit', 'auction', 'info'].forEach(t => {
    document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== tabName);
    const navBtn = document.getElementById(`nav-${t}`);
    navBtn.classList.toggle('text-indigo-900', t === tabName);
    navBtn.classList.toggle('font-bold', t === tabName);
    navBtn.classList.toggle('text-slate-500', t !== tabName);
  });

  if (tabName === 'auction') loadPublicAuctions();
}

function toggleLang() {
  currentLang = currentLang === 'en' ? 'id' : 'en';
  const langBtn = document.getElementById('langToggle');
  if (langBtn) {
    langBtn.innerText = currentLang === 'id' ? '🇮🇩 ID' : '🇬🇧 EN';
  }

 const dict = {
    en: {
      dash_welcome: 'Total On-Chain Pi Volume',
      btn_sync: 'Sync Cloud',
      stat_manual: 'Off-Chain Ledger',
      stat_credit: 'Active Micro-Credit',
      recent_tx: 'Recent Ledger Activity',
      pos_title: 'Minimarket & MSME POS',
      store_header_label: '🏪 Store / Minimarket Name (Receipt Header)',
      store_header_ph: 'e.g. Berkah Jaya Store / Nusa Minimarket',
      wd_balance_label: 'Withdrawable Merchant Balance',
      wd_amount_label: 'Withdrawal Amount (π)',
      wd_btn: '💸 Withdraw to My Pi Wallet',
      coop_header_label: '🏛️ Company / Bank / Cooperative Name (Receipt Header)',
      coop_header_ph: 'e.g. Mandiri Jaya Savings & Loan Cooperative',
      cred_title: 'Micro-Credit & Installment Cards',
      cred_sub: 'Track daily, weekly, or monthly productive micro-enterprise installments locally and sync on demand.',
      cred_name_ph: 'Member / Client Name',
      cred_biz_ph: 'Business Unit (e.g. Retail, Services)',
      cred_col_ph: 'Collateral / Guarantee (optional, e.g. Title, Gold, NFT)',
      freq_daily: 'Daily',
      freq_weekly: 'Weekly',
      freq_monthly: 'Monthly',
      cred_create_btn: '+ Create Installment Card',
      auc_board_btn: 'Live P2P Auctions',
      auc_create_btn: '+ List Auction (3.14 π)',
      auc_rules: 'P2P Auction Rules: Strictly Peer-to-Peer between Pioneers. Features Anti-Sniping (+2 min auto-extend) on last-minute bids. Final settlement and delivery are arranged directly with the seller\'s Pi handle.',
      info_title: 'Account & Network Mode',
      nav_dash: 'Dashboard',
      nav_pos: 'POS',
      nav_cred: 'Credit',
      nav_auc: 'Auction',
      nav_info: 'Info'
    },
    id: {
      dash_welcome: 'Total Volume Pi On-Chain',
      btn_sync: 'Sinkron Cloud',
      stat_manual: 'Catatan Manual',
      stat_credit: 'Piutang Mikro Aktif',
      recent_tx: 'Aktivitas Kasir Terbaru',
      pos_title: 'Kasir Minimarket & UMKM',
      store_header_label: '🏪 Nama Toko / Minimarket (Header Struk)',
      store_header_ph: 'Contoh: Toko Berkah Jaya / Nusa Minimarket',
      wd_balance_label: 'Saldo Merchant Siap Tarik',
      wd_amount_label: 'Jumlah Penarikan (π)',
      wd_btn: '💸 Tarik ke Pi Wallet Saya',
      coop_header_label: '🏛️ Nama Perusahaan / Bank / Koperasi (Header Struk)',
      coop_header_ph: 'Contoh: Koperasi Simpan Pinjam Maju Jaya',
      cred_title: 'Kartu Piutang & Angsuran Mikro',
      cred_sub: 'Catat angsuran harian, mingguan, atau bulanan lengkap dengan NusaScore & agunan.',
      cred_name_ph: 'Nama Anggota / Debitur',
      cred_biz_ph: 'Unit Usaha (mis. Ritel, Jasa, Dagang)',
      cred_col_ph: 'Agunan / Jaminan (opsional, mis. BPKB, Sertifikat, NFT)',
      freq_daily: 'Harian',
      freq_weekly: 'Mingguan',
      freq_monthly: 'Bulanan',
      cred_create_btn: '+ Buat Kartu Angsuran Koperasi',
      auc_board_btn: 'Papan Lelang P2P',
      auc_create_btn: '+ Pasang Lelang (3.14 π)',
      auc_rules: 'Aturan Lelang P2P: Transaksi langsung antar-Pioneer (Peer-to-Peer). Dilengkapi Anti-Sniping (+2 menit otomatis) pada tawaran menit akhir. Serah terima barang/NFT dilakukan langsung dengan penjual.',
      info_title: 'Akun & Mode Jaringan',
      nav_dash: 'Beranda',
      nav_pos: 'Kasir',
      nav_cred: 'Piutang',
      nav_auc: 'Lelang',
      nav_info: 'Info'
    }
  };
  
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    if (dict[currentLang][key]) el.innerText = dict[currentLang][key];
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (dict[currentLang][key]) el.placeholder = dict[currentLang][key];
  });
}

// Override native browser alert() to hide "nusaledger-testnet.vercel.app"
const _nativeAlert = window.alert;
window.alert = function (message) {
  const modal = document.getElementById('nlAlertModal');
  const msgEl = document.getElementById('nlAlertMessage');
  if (modal && msgEl) {
    msgEl.innerText = String(message ?? '');
    modal.classList.remove('hidden');
  } else {
    _nativeAlert(message);
  }
};

function closeNlAlert() {
  const modal = document.getElementById('nlAlertModal');
  if (modal) modal.classList.add('hidden');
}

// Boot
window.addEventListener('DOMContentLoaded', async () => {
  applySavedDarkNightTheme();
  updateSoundControlUI();
  ensurePiSdkInitialized().catch(err => console.warn('Pi SDK init notice:', err.message));
  updateUserUI();
  refreshDashboardStats();
  const storeInput = document.getElementById('storeNameInput');
  if (storeInput) storeInput.value = localStorage.getItem(STORE_NAME_KEY) || '';

  // Auto-open P2P Auction Winner Receipt if accessed via PiNet share link
  const params = new URLSearchParams(window.location.search);
  const sharedAuctionId = params.get('auction_receipt');
  if (sharedAuctionId && supabaseClient) {
    switchTab('auction');
    const { data: sharedAuc } = await supabaseClient
      .from('auctions')
      .select('*')
      .eq('id', sharedAuctionId)
      .single();
    if (sharedAuc) {
      openWinnerReceiptModal(sharedAuc);
    }
  }
});

// ==========================================
// 1. CONFIGURATION & INITIALIZATION
// ==========================================
const SUPABASE_URL = 'https://djrzmwoovfpipmqiapuk.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_s4gs7d4ylBU-ro20DHNhhw_myYwYwkU';
const supabaseClient = window.supabase ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const STORAGE_KEYS = {
  TX: 'nusaledger_transactions_v1',
  CREDIT: 'nusaledger_installments_v1',
  USER: 'nusaledger_user_v1',
  SANDBOX: 'nusaledger_sandbox_mode'
};

let currentUser = JSON.parse(localStorage.getItem(STORAGE_KEYS.USER) || 'null');
let compressedMediaQueue = []; // Array of { blob, type, ext, name }
let currentAuctionFilter = 'ALL';
let currentLang = 'en';

// Initialize Pi SDK v2.0
function initPiSdk() {
  const isSandbox = localStorage.getItem(STORAGE_KEYS.SANDBOX) !== 'false';
  document.getElementById('sandboxToggle').checked = isSandbox;
  document.getElementById('envBadge').innerText = isSandbox ? 'Sandbox / Testnet Mode' : 'Pi Mainnet Production';

  if (window.Pi) {
    window.Pi.init({ version: '2.0', sandbox: isSandbox });
  }
}

function toggleSandboxMode() {
  const checked = document.getElementById('sandboxToggle').checked;
  localStorage.setItem(STORAGE_KEYS.SANDBOX, checked ? 'true' : 'false');
  alert('Network mode updated. Reloading application...');
  window.location.reload();
}

// ==========================================
// 2. PI AUTHENTICATION & BACKEND VERIFICATION
// ==========================================
async function connectPi() {
  if (!window.Pi) {
    alert('Please open NusaLedger inside Pi Browser or Pi Sandbox.');
    return;
  }

  try {
    const scopes = ['username', 'payments'];
    const auth = await window.Pi.authenticate(scopes, onIncompletePaymentFound);

    // Verify token on backend (/api/pi-auth)
    const verifyRes = await fetch('/api/pi-auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: auth.accessToken })
    });

    const verifiedData = await verifyRes.json();
    if (!verifyRes.ok || !verifiedData.verified) {
      throw new Error(verifiedData.error || 'Server verification failed');
    }

    currentUser = {
      uid: verifiedData.user.uid,
      username: verifiedData.user.username
    };
    localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(currentUser));
    updateUserUI();

    // Upsert user to Supabase on login
    if (supabaseClient) {
      await supabaseClient.from('users').upsert({
        pi_uid: currentUser.uid,
        username: currentUser.username,
        last_login: new Date().toISOString()
      });
    }
  } catch (err) {
    console.error('Pi Auth Error:', err);
    alert('Authentication cancelled or failed: ' + err.message);
  }
}

function onIncompletePaymentFound(payment) {
  console.warn('Incomplete payment detected:', payment.identifier);
  if (payment.transaction && payment.transaction.txid) {
    fetch('/api/pi-complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentId: payment.identifier, txid: payment.transaction.txid })
    });
  }
}

function updateUserUI() {
  if (currentUser) {
    document.getElementById('authBtn').innerText = `@${currentUser.username}`;
    document.getElementById('infoUsername').innerText = `@${currentUser.username}`;
    document.getElementById('infoUid').innerText = currentUser.uid;
    const contactInput = document.getElementById('aucContact');
    if (contactInput && !contactInput.value) contactInput.value = `@${currentUser.username}`;
  }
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

    document.getElementById('lastSyncTime').innerText = new Date().toLocaleTimeString();
    alert('Cloud sync completed successfully.');
  } catch (err) {
    alert('Sync error: ' + err.message);
  } finally {
    btn.innerHTML = '<span>☁️</span><span>Sync Cloud</span>';
  }
}

// ==========================================
// 4. HYBRID POS MODULE (PI ON-CHAIN + MANUAL)
// ==========================================
function updatePosFeePreview() {
  const amt = parseFloat(document.getElementById('posAmount').value) || 0;
  const fee = amt * 0.005; // 0.5% developer micro-fee
  document.getElementById('posFeePreview').value = `${fee.toFixed(4)} π`;
}

function recordManualPos() {
  const customer = document.getElementById('posCustomer').value.trim();
  const item = document.getElementById('posItem').value.trim();
  const amount = parseFloat(document.getElementById('posAmount').value) || 0;
  const note = document.getElementById('posManualNote').value.trim();

  if (!customer || !item) return alert('Customer name and item description are required.');

  const txs = getLocalList(STORAGE_KEYS.TX);
  txs.unshift({
    id: 'TX-' + Date.now(),
    customer_name: customer,
    item_summary: item,
    amount_pi: amount,
    fee_pi: 0,
    offchain_note: note || 'Off-chain manual ledger entry',
    payment_method: 'MANUAL_RECORD',
    status: 'COMPLETED',
    created_at: new Date().toISOString(),
    synced: false
  });

  saveLocalList(STORAGE_KEYS.TX, txs);
  document.getElementById('posCustomer').value = '';
  document.getElementById('posItem').value = '';
  document.getElementById('posAmount').value = '';
  switchTab('dashboard');
}

async function executePiPayment({ amount, memo, metadata, onSuccess }) {
  if (!window.Pi) return alert('Pi SDK not detected. Please open in Pi Browser.');

  try {
    // Selalu pastikan sesi Pi SDK aktif di sesi browser saat ini sebelum memanggil createPayment
    const auth = await window.Pi.authenticate(['username', 'payments'], onIncompletePaymentFound);
    currentUser = { uid: auth.user.uid, username: auth.user.username };
    localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(currentUser));
    updateUserUI();
  } catch (authErr) {
    return alert('Please authorize Pi session first: ' + authErr.message);
  }

  window.Pi.createPayment(
    { amount, memo, metadata },
    {
      onReadyForServerApproval: async (paymentId) => {
        await fetch('/api/pi-approve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paymentId })
        });
      },
      onReadyForServerCompletion: async (paymentId, txid) => {
        await fetch('/api/pi-complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paymentId, txid })
        });
        if (onSuccess) onSuccess(paymentId, txid);
      },
      onCancel: (paymentId) => console.log('Payment cancelled:', paymentId),
      onError: (error) => alert('Pi Payment Error: ' + error.message)
    }
  );
}

function processPosPiPayment() {
  const customer = document.getElementById('posCustomer').value.trim();
  const item = document.getElementById('posItem').value.trim();
  const baseAmount = parseFloat(document.getElementById('posAmount').value);

  if (!customer || !item || !baseAmount || baseAmount <= 0) {
    return alert('Please enter valid customer, item, and Pi amount.');
  }

  const fee = Number((baseAmount * 0.005).toFixed(6));
  const totalCharge = Number((baseAmount + fee).toFixed(6));

  executePiPayment({
    amount: totalCharge,
    memo: `NusaLedger POS: ${item}`,
    metadata: { type: 'POS_PAYMENT', customer, item, baseAmount, fee },
    onSuccess: async (paymentId, txid) => {
      const txs = getLocalList(STORAGE_KEYS.TX);
      const record = {
        id: 'TX-' + Date.now(),
        customer_name: customer,
        item_summary: item,
        amount_pi: baseAmount,
        fee_pi: fee,
        payment_method: 'PI_ONCHAIN',
        pi_payment_id: paymentId,
        txid: txid,
        status: 'COMPLETED',
        created_at: new Date().toISOString(),
        synced: false
      };
      txs.unshift(record);
      saveLocalList(STORAGE_KEYS.TX, txs);
      await syncToCloud();
      switchTab('dashboard');
    }
  });
}

function renderRecentTransactions(txs) {
  const container = document.getElementById('recentTxList');
  if (!txs.length) {
    container.innerHTML = '<p class="text-center py-4 text-slate-400">No transactions recorded yet.</p>';
    return;
  }

  container.innerHTML = txs.slice(0, 6).map(t => `
    <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 border border-slate-100">
      <div>
        <p class="font-bold text-slate-800">${t.item_summary}</p>
        <p class="text-[11px] text-slate-500">${t.customer_name} • ${t.payment_method === 'PI_ONCHAIN' ? '⚡ Pi On-Chain' : '📒 Manual Log'}</p>
      </div>
      <div class="text-right">
        <p class="font-bold ${t.payment_method === 'PI_ONCHAIN' ? 'text-amber-600' : 'text-slate-700'}">${Number(t.amount_pi).toFixed(2)} π</p>
        <p class="text-[10px] ${t.synced ? 'text-emerald-600' : 'text-slate-400'}">${t.synced ? 'Synced' : 'Local'}</p>
      </div>
    </div>
  `).join('');
}

// ==========================================
// 5. MICRO-CREDIT & INSTALLMENT CARDS (WITH RECEIPT & LOGS)
// ==========================================
function speakAccessible(text) {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = currentLang === 'id' ? 'id-ID' : 'en-US';
    window.speechSynthesis.speak(utter);
  }
}

function calcNextDue(freq) {
  const days = freq === 'WEEKLY' ? 7 : 1;
  return new Date(Date.now() + days * 86400000).toISOString();
}

function addInstallmentCard() {
  const name = document.getElementById('credName').value.trim();
  const biz = document.getElementById('credBiz').value.trim();
  const principal = parseFloat(document.getElementById('credPrincipal').value);
  const tenor = parseInt(document.getElementById('credTenor').value, 10);
  const freq = document.getElementById('credFreq').value;

  if (!name || !principal || !tenor) return alert('Please complete member name, total Pi, and tenor.');

  const list = getLocalList(STORAGE_KEYS.CREDIT);
  const newCard = {
    id: 'CR-' + Date.now(),
    borrower_name: name,
    business_type: biz || 'Micro Enterprise',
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
  speakAccessible(`Installment card created for ${name}, total ${principal} Pi.`);
}

function payOneInstallment(id, isFullPayoff = false) {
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
    note: isFullPayoff ? 'Full Payoff Settlement' : `Installment #${item.paid_tenor}`
  });

  saveLocalList(STORAGE_KEYS.CREDIT, list);
  speakAccessible(`Recorded ${stepAmount} Pi for ${item.borrower_name}. Remaining balance ${Math.max(0, item.principal_pi - item.paid_pi).toFixed(2)} Pi.`);
  openCreditReceiptModal(item.id);
}

function openCreditReceiptModal(id) {
  const list = getLocalList(STORAGE_KEYS.CREDIT);
  const item = list.find(c => c.id === id);
  if (!item) return;

  const remaining = Number(Math.max(0, item.principal_pi - item.paid_pi).toFixed(4));
  const logs = Array.isArray(item.payment_logs) ? item.payment_logs : [];
  const lastLog = logs[0];

  document.getElementById('creditReceiptSummary').innerHTML = `
    <p><strong>CARD ID:</strong> ${item.id}</p>
    <p><strong>MEMBER:</strong> ${item.borrower_name} (${item.business_type})</p>
    <p><strong>PROGRESS:</strong> ${item.paid_tenor} / ${item.total_tenor} (${item.frequency})</p>
    <p><strong>TOTAL PAID:</strong> ${item.paid_pi} π / ${item.principal_pi} π</p>
    <p><strong>REMAINING:</strong> <span class="text-amber-700 font-bold">${remaining} π</span></p>
    <p><strong>LAST PAYMENT:</strong> ${lastLog ? `${lastLog.amount_pi} π (${new Date(lastLog.paid_at).toLocaleString()})` : 'No payment yet'}</p>
    <p><strong>STATUS:</strong> ${item.status}</p>
  `;

  document.getElementById('creditLogsContainer').innerHTML = logs.length
    ? logs.map(l => `<div class="flex justify-between border-b border-slate-200/70 pb-1"><span>#${l.seq} • ${new Date(l.paid_at).toLocaleDateString()}</span><span class="font-bold text-emerald-700">+${l.amount_pi} π</span></div>`).join('')
    : '<p class="text-slate-400">No installment payments recorded yet.</p>';

  document.getElementById('creditReceiptActions').innerHTML = `
    <button onclick="downloadCreditReceiptPng('${item.id}')" class="py-2.5 px-3 rounded-xl bg-indigo-900 text-white font-bold text-xs">
      ⬇️ Save PNG Receipt
    </button>
    <button onclick="copyCreditReceiptText('${item.id}')" class="py-2.5 px-3 rounded-xl bg-emerald-600 text-white font-bold text-xs">
      📋 Copy Text Share
    </button>
  `;

  document.getElementById('creditReceiptModal').classList.remove('hidden');
}

function closeCreditModal() {
  document.getElementById('creditReceiptModal').classList.add('hidden');
}

function copyCreditReceiptText(id) {
  const item = getLocalList(STORAGE_KEYS.CREDIT).find(c => c.id === id);
  if (!item) return;
  const remaining = Number(Math.max(0, item.principal_pi - item.paid_pi).toFixed(4));
  const text = [
    `=== NUSALEDGER INSTALLMENT RECEIPT ===`,
    `Card ID   : ${item.id}`,
    `Member    : ${item.borrower_name} (${item.business_type})`,
    `Progress  : ${item.paid_tenor}/${item.total_tenor} (${item.frequency})`,
    `Total Paid: ${item.paid_pi} Pi`,
    `Remaining : ${remaining} Pi`,
    `Status    : ${item.status}`,
    `Date      : ${new Date().toLocaleString()}`,
    `Verified by NusaLedger Web3 Cooperative`
  ].join('\n');

  navigator.clipboard.writeText(text).then(() => alert('Installment receipt copied! Ready to paste & send to member.'));
}

function downloadCreditReceiptPng(id) {
  const item = getLocalList(STORAGE_KEYS.CREDIT).find(c => c.id === id);
  if (!item) return;
  const remaining = Number(Math.max(0, item.principal_pi - item.paid_pi).toFixed(4));
  const canvas = document.getElementById('creditReceiptCanvas');
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#1e1b4b';
  ctx.fillRect(0, 0, 800, 560);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(24, 24, 752, 512);

  ctx.fillStyle = '#1e1b4b';
  ctx.font = 'bold 26px sans-serif';
  ctx.fillText('NUSALEDGER — INSTALLMENT RECEIPT', 50, 75);

  ctx.fillStyle = '#334155';
  ctx.font = '19px monospace';
  ctx.fillText(`Card ID     : ${item.id}`, 50, 130);
  ctx.fillText(`Member Name : ${item.borrower_name}`, 50, 170);
  ctx.fillText(`Business    : ${item.business_type}`, 50, 210);
  ctx.fillText(`Installment : ${item.paid_tenor} of ${item.total_tenor} (${item.frequency})`, 50, 250);
  ctx.fillText(`Total Paid  : ${item.paid_pi} Pi`, 50, 290);
  ctx.fillText(`Remaining   : ${remaining} Pi`, 50, 330);
  ctx.fillText(`Status      : ${item.status}`, 50, 370);
  ctx.fillText(`Timestamp   : ${new Date().toLocaleString()}`, 50, 410);

  ctx.fillStyle = '#059669';
  ctx.font = 'bold 16px sans-serif';
  ctx.fillText('Official Digital Proof of Micro-Credit Installment', 50, 475);

  const link = document.createElement('a');
  link.download = `Installment-${item.borrower_name.replace(/\s+/g, '_')}-${item.paid_tenor}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}

function renderInstallmentCards(list) {
  const container = document.getElementById('installmentList');
  if (!list.length) {
    container.innerHTML = '<p class="text-xs text-slate-400 text-center py-4">No active installment cards.</p>';
    return;
  }

  container.innerHTML = list.map(c => {
    const pct = Math.min(100, Math.round((c.paid_tenor / c.total_tenor) * 100));
    const isOverdue = c.status === 'ACTIVE' && c.next_due_date && new Date(c.next_due_date).getTime() < Date.now();
    return `
      <div class="bg-white rounded-2xl p-4 border border-slate-200 shadow-sm space-y-2.5">
        <div onclick="openCreditReceiptModal('${c.id}')" class="flex justify-between items-start cursor-pointer">
          <div>
            <h4 class="text-sm font-bold text-slate-900 underline decoration-indigo-200">${c.borrower_name}</h4>
            <p class="text-[11px] text-slate-500">${c.business_type} • ${c.frequency}</p>
          </div>
          <div class="text-right space-y-1">
            <span class="px-2 py-0.5 text-[10px] font-bold rounded-full ${c.status === 'PAID_OFF' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}">
              ${c.paid_tenor}/${c.total_tenor} Paid
            </span>
            ${isOverdue ? '<p class="text-[10px] font-bold text-rose-600">⚠️ Due Now</p>' : ''}
          </div>
        </div>
        <div onclick="openCreditReceiptModal('${c.id}')" class="w-full bg-slate-100 h-2 rounded-full overflow-hidden cursor-pointer">
          <div class="bg-indigo-900 h-full transition-all" style="width:${pct}%"></div>
        </div>
        <div class="flex justify-between items-center text-xs pt-1 gap-1.5">
          <button onclick="openCreditReceiptModal('${c.id}')" class="text-slate-600 text-left">
            Paid: <strong>${c.paid_pi}</strong> / ${c.principal_pi} π <span class="text-[10px] text-indigo-700 block">Tap for Receipt & Logs</span>
          </button>
          ${
            c.status !== 'PAID_OFF'
              ? `<div class="flex gap-1.5">
                  <button onclick="payOneInstallment('${c.id}', false)" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold text-[11px]">+1 Pay</button>
                  <button onclick="payOneInstallment('${c.id}', true)" class="px-2 py-1.5 rounded-lg bg-slate-800 text-white font-semibold text-[11px]">Pay Off</button>
                </div>`
              : '<span class="text-emerald-600 font-bold">Settled ✓</span>'
          }
        </div>
      </div>
    `;
  }).join('');
}

// ==========================================
// 6. CLIENT-SIDE MEDIA COMPRESSION (< 150 KB)
// ==========================================
async function handleMediaCompress(event) {
  const file = event.target.files[0];
  if (!file) return;

  const statusEl = document.getElementById('compressStatus');
  const previewImg = document.getElementById('mediaPreviewImg');
  statusEl.classList.remove('hidden');

  if (file.type.startsWith('video/')) {
    if (file.size > 512 * 1024) {
      alert('Short video must be under 500 KB to preserve server bandwidth. Please trim or use an image.');
      event.target.value = '';
      return;
    }
    compressedMediaBlob = file;
    compressedMediaType = file.type;
    statusEl.innerText = `Video ready (${(file.size / 1024).toFixed(1)} KB)`;
    previewImg.classList.add('hidden');
    return;
  }

  // Compress Image via HTML5 Canvas to WebP (< 150 KB)
  const img = new Image();
  img.src = URL.createObjectURL(file);
  await new Promise(resolve => (img.onload = resolve));

  const maxDim = 960;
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
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, width, height);

  let quality = 0.78;
  let blob = await new Promise(res => canvas.toBlob(res, 'image/webp', quality));
  while (blob && blob.size > 145 * 1024 && quality > 0.3) {
    quality -= 0.1;
    blob = await new Promise(res => canvas.toBlob(res, 'image/webp', quality));
  }

  compressedMediaBlob = blob;
  compressedMediaType = 'image/webp';
  previewImg.src = URL.createObjectURL(blob);
  previewImg.classList.remove('hidden');
  statusEl.innerText = `Compressed automatically: ${(file.size / 1024).toFixed(0)} KB → ${(blob.size / 1024).toFixed(1)} KB (WebP)`;
}

// ==========================================
// 7. P2P AUCTION MODULE & WINNER RECEIPT GENERATOR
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
  const contact = document.getElementById('aucContact').value.trim() || `@${currentUser.username}`;

  if (!title || !desc || !compressedMediaBlob) {
    return alert('Please upload compressed media, title, and description.');
  }

  // Pay 3.14 Pi Listing Fee via Pi SDK
  executePiPayment({
    amount: 3.14,
    memo: `NusaLedger P2P Auction Listing: ${title}`,
    metadata: { type: 'AUCTION_LISTING', title },
    onSuccess: async (paymentId, txid) => {
      try {
        const ext = compressedMediaType === 'image/webp' ? 'webp' : 'mp4';
        const filePath = `${currentUser.uid}/${Date.now()}.${ext}`;

        const { error: uploadErr } = await supabaseClient.storage
          .from('auction-media')
          .upload(filePath, compressedMediaBlob, { contentType: compressedMediaType });

        if (uploadErr) throw uploadErr;

        const { data: publicUrlData } = supabaseClient.storage
          .from('auction-media')
          .getPublicUrl(filePath);

        const endsAt = new Date(Date.now() + durationHours * 3600 * 1000).toISOString();

        const { error: dbErr } = await supabaseClient.from('auctions').insert({
          seller_uid: currentUser.uid,
          seller_username: currentUser.username,
          title,
          category,
          description: desc,
          contact_handle: contact,
          media_url: publicUrlData.publicUrl,
          media_type: compressedMediaType,
          starting_price_pi: startPrice,
          bid_increment_pi: stepPrice,
          current_bid_pi: startPrice,
          listing_payment_id: paymentId,
          listing_txid: txid,
          ends_at: endsAt
        });

        if (dbErr) throw dbErr;

        alert('Auction published live to P2P Board!');
        toggleAuctionView('board');
        loadPublicAuctions();
      } catch (err) {
        alert('Error saving auction after payment: ' + err.message);
      }
    }
  });
}

async function loadPublicAuctions() {
  const feed = document.getElementById('auctionFeed');
  if (!supabaseClient) return;

  const { data, error } = await supabaseClient
    .from('auctions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(20);

  if (error || !data || !data.length) {
    feed.innerHTML = '<p class="text-xs text-slate-400 text-center py-6">No P2P auctions posted yet.</p>';
    return;
  }

  feed.innerHTML = data.map(auc => {
    const isEnded = new Date(auc.ends_at).getTime() <= Date.now();
    const nextBid = Number((Number(auc.current_bid_pi) + Number(auc.bid_increment_pi)).toFixed(4));
    const mediaHtml = auc.media_type.startsWith('video/')
      ? `<video src="${auc.media_url}" controls class="w-full h-44 object-cover bg-black"></video>`
      : `<img src="${auc.media_url}" alt="${auc.title}" class="w-full h-44 object-cover" />`;

    return `
      <div class="bg-white rounded-2xl overflow-hidden border border-slate-200 shadow-sm">
        ${mediaHtml}
        <div class="p-4 space-y-2.5">
          <div class="flex justify-between items-start gap-2">
            <div>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-50 text-indigo-800">${auc.category === 'NFT_DIGITAL' ? 'NFT / Digital' : 'Physical Item'}</span>
              <h4 class="text-sm font-bold text-slate-900 mt-1">${auc.title}</h4>
            </div>
            <span class="text-[10px] font-bold px-2 py-1 rounded-lg ${isEnded ? 'bg-slate-200 text-slate-700' : 'bg-emerald-100 text-emerald-800'}">
              ${isEnded ? 'ENDED' : 'LIVE'}
            </span>
          </div>
          <p class="text-xs text-slate-600">${auc.description}</p>
          <div class="bg-slate-50 p-2.5 rounded-xl flex justify-between items-center text-xs">
            <div>
              <p class="text-[10px] text-slate-400">Highest Bid</p>
              <p class="font-extrabold text-amber-600 text-sm">${Number(auc.current_bid_pi).toFixed(2)} π</p>
            </div>
            <div class="text-right">
              <p class="text-[10px] text-slate-400">Leader / Seller</p>
              <p class="font-semibold text-slate-700">${auc.highest_bidder_username ? '@' + auc.highest_bidder_username : 'No bids'} • ${auc.contact_handle}</p>
            </div>
          </div>
          ${
            !isEnded
              ? `<button onclick="placeP2PBid('${auc.id}', ${nextBid})" class="w-full py-2.5 rounded-xl bg-indigo-900 hover:bg-indigo-950 text-white font-bold text-xs">
                  Place Bid (${nextBid} π)
                </button>`
              : `<button onclick='openWinnerReceiptModal(${JSON.stringify(auc).replace(/'/g, "&#39;")})' class="w-full py-2.5 rounded-xl bg-amber-500 text-slate-950 font-extrabold text-xs">
                  🏆 View & Download Winner Receipt
                </button>`
          }
        </div>
      </div>
    `;
  }).join('');
}

async function placeP2PBid(auctionId, bidAmount) {
  if (!currentUser) return alert('Please connect your Pi account to place a bid.');

  const { error } = await supabaseClient
    .from('auctions')
    .update({
      current_bid_pi: bidAmount,
      highest_bidder_uid: currentUser.uid,
      highest_bidder_username: currentUser.username
    })
    .eq('id', auctionId);

  if (error) return alert('Bid failed: ' + error.message);
  alert(`Bid of ${bidAmount} π recorded!`);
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
      <button onclick='downloadReceiptPng(${JSON.stringify(auc).replace(/'/g, "&#39;")})' class="w-full py-2.5 rounded-xl bg-emerald-600 text-white font-bold text-xs">
        ⬇️ Download Print-Ready Receipt (PNG)
      </button>
      <div class="pt-1">
        <p class="text-[10px] text-slate-500 mb-1">Direct PiNet Receipt Link (Copy for Browser):</p>
        <input type="text" readonly value="${pinetShareUrl}" onclick="this.select();document.execCommand('copy');" class="w-full px-2.5 py-1.5 text-[11px] bg-slate-100 border border-slate-300 rounded-lg font-mono" />
      </div>
    `;
  } else {
    actions.innerHTML = `
      <button onclick='unlockReceiptWithPi(${JSON.stringify(auc).replace(/'/g, "&#39;")})' class="w-full py-2.5 rounded-xl bg-amber-500 text-slate-950 font-extrabold text-xs">
        Pay 0.50 π to Unlock & Download Official Receipt
      </button>
    `;
  }

  modal.classList.remove('hidden');
}

function closeReceiptModal() {
  document.getElementById('receiptModal').classList.add('hidden');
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

      auc.receipt_unlocked = true;
      auc.receipt_txid = txid;
      openWinnerReceiptModal(auc);
      downloadReceiptPng(auc);
    }
  });
}

function downloadReceiptPng(auc) {
  const canvas = document.getElementById('receiptCanvas');
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 800, 520);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(24, 24, 752, 472);

  ctx.fillStyle = '#1e1b4b';
  ctx.font = 'bold 26px sans-serif';
  ctx.fillText('NUSALEDGER — OFFICIAL P2P AUCTION RECEIPT', 50, 75);

  ctx.fillStyle = '#334155';
  ctx.font = '18px monospace';
  ctx.fillText(`Auction ID   : ${auc.id}`, 50, 130);
  ctx.fillText(`Item Title   : ${auc.title}`, 50, 165);
  ctx.fillText(`Winner       : @${auc.highest_bidder_username || 'N/A'}`, 50, 200);
  ctx.fillText(`Winning Bid  : ${auc.current_bid_pi} Pi`, 50, 235);
  ctx.fillText(`Seller Handle: ${auc.contact_handle}`, 50, 270);
  ctx.fillText(`Receipt TXID : ${auc.receipt_txid || 'ON-CHAIN-VERIFIED'}`, 50, 305);

  ctx.fillStyle = '#92400e';
  ctx.font = '14px sans-serif';
  ctx.fillText('Notice: Strictly Peer-to-Peer (P2P). Arrange final payment & handover directly with seller.', 50, 380);

  const link = document.createElement('a');
  link.download = `NusaLedger-Receipt-${auc.id.slice(0, 8)}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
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
  const dict = {
    en: {
      dash_welcome: 'Total On-Chain Pi Volume',
      btn_sync: 'Sync Cloud',
      stat_manual: 'Off-Chain Ledger',
      stat_credit: 'Active Micro-Credit',
      recent_tx: 'Recent Ledger Activity',
      pos_title: 'Hybrid Point of Sale',
      pos_sub: 'Accept Pi Network on-chain payments (0.5% service fee) or log offline manual merchant records.'
    },
    id: {
      dash_welcome: 'Total Volume Pi On-Chain',
      btn_sync: 'Sinkron Cloud',
      stat_manual: 'Catatan Manual',
      stat_credit: 'Piutang Mikro Aktif',
      recent_tx: 'Aktivitas Kasir Terbaru',
      pos_title: 'Kasir Hibrida (Pi + Manual)',
      pos_sub: 'Terima pembayaran Pi on-chain (biaya layanan 0,5%) atau catat transaksi manual harian.'
    }
  };

  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    if (dict[currentLang][key]) el.innerText = dict[currentLang][key];
  });
}

// Boot
window.addEventListener('DOMContentLoaded', () => {
  initPiSdk();
  updateUserUI();
  refreshDashboardStats();
});

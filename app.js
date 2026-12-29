const DB_NAME = 'blood_tracker_db';
const DB_VERSION = 1;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('donations')) {
        const store = db.createObjectStore('donations', { keyPath: 'id' });
        store.createIndex('by_date', 'date', { unique: false });
      }
      if (!db.objectStoreNames.contains('ferritin_logs')) {
        const store = db.createObjectStore('ferritin_logs', { keyPath: 'id' });
        store.createIndex('by_date', 'date', { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function putItem(db, storeName, item) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(item);
    tx.oncomplete = () => resolve(item);
    tx.onerror = () => reject(tx.error);
  });
}

function deleteItem(db, storeName, id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function getAllItems(db, storeName) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function daysBetween(isoDateA, isoDateB) {
  const a = new Date(`${isoDateA}T00:00:00`);
  const b = new Date(`${isoDateB}T00:00:00`);
  return Math.round((b - a) / 86400000);
}

function renderEligibility(donations) {
  const box = document.getElementById('eligibilityBox');
  if (!donations.length) {
    box.textContent = 'Aucun don enregistré pour le moment.';
    return;
  }

  const sorted = [...donations].sort((a, b) => b.date.localeCompare(a.date));
  const last = sorted[0];
  const today = new Date().toISOString().slice(0, 10);
  const elapsed = daysBetween(last.date, today);

  const indicativeDays =
    last.type === 'plasma' ? 14 : last.type === 'plaquettes' ? 28 : 56;
  const remaining = indicativeDays - elapsed;

  if (remaining > 0) {
    box.textContent = `Dernier don : ${last.date} (${last.type}, il y a ${elapsed} j). Repère indicatif : ~${remaining} j avant le seuil minimal du type de don.`;
  } else {
    box.textContent = `Dernier don : ${last.date} (${last.type}, il y a ${elapsed} j). Repère indicatif dépassé — à faire valider par le médecin de collecte.`;
  }
}

function renderLists(db, donations, ferritinLogs) {
  const dList = document.getElementById('donationsList');
  const fList = document.getElementById('ferritinList');

  const dSorted = [...donations].sort((a, b) => b.date.localeCompare(a.date));
  dList.innerHTML = dSorted.length
    ? dSorted
        .map(
          (d) => `
        <li>
          <div>
            <strong>${d.date}</strong> · ${d.type}
            ${d.lieu ? `<br><span style="color:#64748b">${escapeHtml(d.lieu)}</span>` : ''}
            ${d.notes ? `<br><span style="color:#64748b">${escapeHtml(d.notes)}</span>` : ''}
          </div>
          <button class="danger" data-del-store="donations" data-id="${d.id}">Suppr.</button>
        </li>`
        )
        .join('')
    : '<li>Aucun don.</li>';

  const fSorted = [...ferritinLogs].sort((a, b) => b.date.localeCompare(a.date));
  fList.innerHTML = fSorted.length
    ? fSorted
        .map((f) => {
          const bounds =
            f.lab_ref_min != null || f.lab_ref_max != null
              ? ` (labo : ${f.lab_ref_min ?? '?'}–${f.lab_ref_max ?? '?'})`
              : '';
          return `
            <li>
              <div>
                <strong>${f.date}</strong> · ${f.value_ng_ml} ng/mL${bounds}
                ${f.notes ? `<br><span style="color:#64748b">${escapeHtml(f.notes)}</span>` : ''}
              </div>
              <button class="danger" data-del-store="ferritin_logs" data-id="${f.id}">Suppr.</button>
            </li>`;
        })
        .join('')
    : '<li>Aucune mesure.</li>';

  document.querySelectorAll('button[data-del-store]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await deleteItem(db, btn.dataset.delStore, btn.dataset.id);
      await refresh(db);
    });
  });
}

function renderChart(donations, ferritinLogs) {
  const svg = document.getElementById('chart');
  const W = 600;
  const H = 210;
  const pad = { top: 18, right: 18, bottom: 28, left: 42 };

  const fSorted = [...ferritinLogs].sort((a, b) => a.date.localeCompare(b.date));
  const dSorted = [...donations].sort((a, b) => a.date.localeCompare(b.date));

  if (!fSorted.length) {
    svg.innerHTML =
      '<text x="300" y="110" text-anchor="middle" fill="#64748b" font-size="14">Ajoute au moins une ferritine pour tracer la courbe.</text>';
    return;
  }

  const allTimes = [
    ...fSorted.map((f) => Date.parse(f.date)),
    ...dSorted.map((d) => Date.parse(d.date)),
  ];
  const minT = Math.min(...allTimes);
  const maxT = Math.max(...allTimes);
  const spanT = Math.max(maxT - minT, 86400000);

  const vals = fSorted.map((f) => Number(f.value_ng_ml));
  const minV = Math.min(0, ...vals);
  const maxV = Math.max(100, ...vals) * 1.1;

  const xOf = (iso) =>
    pad.left + ((Date.parse(iso) - minT) / spanT) * (W - pad.left - pad.right);
  const yOf = (v) =>
    H - pad.bottom - ((v - minV) / (maxV - minV || 1)) * (H - pad.top - pad.bottom);

  const donationLines = dSorted
    .map((d) => {
      const x = xOf(d.date);
      return `<line x1="${x}" y1="${pad.top}" x2="${x}" y2="${H - pad.bottom}" stroke="#ef4444" stroke-dasharray="4 3" stroke-width="1.5" />`;
    })
    .join('');

  const points = fSorted.map((f) => `${xOf(f.date)},${yOf(Number(f.value_ng_ml))}`);
  const polyline =
    points.length > 1
      ? `<polyline fill="none" stroke="#0f172a" stroke-width="2.5" points="${points.join(' ')}" />`
      : '';

  const dots = fSorted
    .map(
      (f) =>
        `<circle cx="${xOf(f.date)}" cy="${yOf(Number(f.value_ng_ml))}" r="4.5" fill="#0f172a"><title>${f.date}: ${f.value_ng_ml}</title></circle>`
    )
    .join('');

  const axis = `
    <line x1="${pad.left}" y1="${H - pad.bottom}" x2="${W - pad.right}" y2="${H - pad.bottom}" stroke="#94a3b8" />
    <line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${H - pad.bottom}" stroke="#94a3b8" />
    <text x="${pad.left - 6}" y="${pad.top + 6}" text-anchor="end" font-size="11" fill="#64748b">${Math.round(maxV)}</text>
    <text x="${pad.left - 6}" y="${H - pad.bottom}" text-anchor="end" font-size="11" fill="#64748b">${Math.round(minV)}</text>
    <text x="${pad.left}" y="${H - 8}" font-size="11" fill="#64748b">${fSorted[0].date}</text>
    <text x="${W - pad.right}" y="${H - 8}" text-anchor="end" font-size="11" fill="#64748b">${fSorted[fSorted.length - 1].date}</text>
  `;

  svg.innerHTML = axis + donationLines + polyline + dots;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function refresh(db) {
  const [donations, ferritinLogs] = await Promise.all([
    getAllItems(db, 'donations'),
    getAllItems(db, 'ferritin_logs'),
  ]);
  renderEligibility(donations);
  renderLists(db, donations, ferritinLogs);
  renderChart(donations, ferritinLogs);
}

function numOrNull(val) {
  if (val === '' || val == null) return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

(async () => {
  const db = await openDb();

  const today = new Date().toISOString().slice(0, 10);
  document.querySelector('#donationForm [name="date"]').value = today;
  document.querySelector('#ferritinForm [name="date"]').value = today;

  document.getElementById('donationForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await putItem(db, 'donations', {
      id: crypto.randomUUID(),
      date: fd.get('date'),
      type: fd.get('type'),
      lieu: String(fd.get('lieu') || '').trim(),
      notes: String(fd.get('notes') || '').trim(),
    });
    e.target.reset();
    e.target.querySelector('[name="date"]').value = today;
    await refresh(db);
  });

  document.getElementById('ferritinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await putItem(db, 'ferritin_logs', {
      id: crypto.randomUUID(),
      date: fd.get('date'),
      value_ng_ml: Number(fd.get('value_ng_ml')),
      lab_ref_min: numOrNull(fd.get('lab_ref_min')),
      lab_ref_max: numOrNull(fd.get('lab_ref_max')),
      notes: String(fd.get('notes') || '').trim(),
    });
    e.target.reset();
    e.target.querySelector('[name="date"]').value = today;
    await refresh(db);
  });

  document.getElementById('exportBtn').addEventListener('click', async () => {
    const [donations, ferritinLogs] = await Promise.all([
      getAllItems(db, 'donations'),
      getAllItems(db, 'ferritin_logs'),
    ]);
    const payload = JSON.stringify(
      {
        exported_at: new Date().toISOString(),
        donations,
        ferritin_logs: ferritinLogs,
      },
      null,
      2
    );
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `suivi-dons-ferritine-${today}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('importInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (Array.isArray(data.donations)) {
        for (const item of data.donations) {
          if (item?.id && item?.date) await putItem(db, 'donations', item);
        }
      }
      if (Array.isArray(data.ferritin_logs)) {
        for (const item of data.ferritin_logs) {
          if (item?.id && item?.date && item?.value_ng_ml != null) {
            await putItem(db, 'ferritin_logs', item);
          }
        }
      }
      await refresh(db);
    } catch {
      alert('Fichier JSON invalide.');
    } finally {
      e.target.value = '';
    }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  await refresh(db);
})();

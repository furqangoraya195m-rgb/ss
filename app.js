let TOKEN = '';
let USER = {};
let TEAMS = [];
let DAYS = ['Day 1', 'Day 2', 'Day 3', 'Day 4', 'Day 5'];

const HIDDEN_REPORT_FIELDS = [
  'Vaccine Required',
  'Vaccine Wastage',
  'Blue Required',
  'Blue Wastage',
  'Red Required',
  'Red Wastage',
  'Vaccine Used',
  'Blue Capsules Used',
  'Red Capsules Used'
];

const READ_ONLY_ANALYSIS_FIELDS = [
  'Target Houses',
  'Target Children',
  'School Children Target',
  'Target MMP',
  'SMC/PMC Target',
  'Vaccine Used',
  'Blue Capsules Used',
  'Red Capsules Used',
  'NA Target / Children Not Available'
];

const WASTAGE_PERCENTAGE_FIELDS = [
  {name: 'Vaccine Wastage', label: 'Vaccine Wastage %'},
  {name: 'Blue Wastage', label: 'Blue Wastage %'},
  {name: 'Red Wastage', label: 'Red Wastage %'}
];

const API_URL = window.APP_CONFIG && window.APP_CONFIG.API_URL || '';
const DB_NAME = 'aic-ucmo-local-v1';
const DB_STORE = 'records';
let LOCAL_DB = null;

function openLocalDB() {
  return new Promise((resolve, reject) => {
    if (LOCAL_DB) return resolve(LOCAL_DB);
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE, {keyPath: 'key'});
      }
    };
    req.onsuccess = () => {
      LOCAL_DB = req.result;
      resolve(LOCAL_DB);
    };
    req.onerror = () => reject(req.error || new Error('Local database could not be opened.'));
  });
}

function dbPut(key, value) {
  return openLocalDB().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put({
      key,
      value,
      updatedAt: new Date().toISOString()
    });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  }));
}

function dbGet(key) {
  return openLocalDB().then(db => new Promise((resolve, reject) => {
    const req = db.transaction(DB_STORE, 'readonly')
      .objectStore(DB_STORE).get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : null);
    req.onerror = () => reject(req.error);
  }));
}

function dbAll() {
  return openLocalDB().then(db => new Promise((resolve, reject) => {
    const req = db.transaction(DB_STORE, 'readonly')
      .objectStore(DB_STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  }));
}

function cacheKey(functionName, args) {
  return 'call:' + functionName + ':' +
    JSON.stringify((args || []).slice(1));
}

function serverCall(functionName, args, success, failure) {
  const ok = success || function(){};
  const bad = failure || showError;
  const key = cacheKey(functionName, args);
  const isAuth = functionName === 'login' || functionName === 'logout';

  async function requestServer() {
    if (!API_URL) {
      throw new Error('API_URL is not configured in config.js.');
    }

    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: JSON.stringify({
        action: 'call',
        functionName,
        args
      })
    });

    const payload = await response.json();
    if (!payload.success) {
      throw new Error(payload.error || 'Server request failed.');
    }
    return payload.data;
  }

  (async function() {
    try {
      if (functionName === 'saveAnalysis') {
        const queue = (await dbGet('pending:analysis')) || [];

        queue.push({
          functionName,
          args,
          queuedAt: new Date().toISOString()
        });

        await dbPut('pending:analysis', queue);

        const all = await dbAll();

        for (const entry of all) {
          if (
            !entry.key.startsWith('call:getReports:') ||
            !Array.isArray(entry.value)
          ) continue;

          const reports = entry.value.map(report => {
            if (String(report.timestamp) !== String(args[1])) {
              return report;
            }

            const updated = JSON.parse(JSON.stringify(report));
            const checked = args[2] || [];
            const edited = args[3] || {};

            updated.fields = (updated.fields || []).map(field => ({
              ...field,
              value: Object.prototype.hasOwnProperty.call(
                edited, field.name
              ) ? edited[field.name] : field.value,
              checked: checked.includes(field.name)
            }));

            updated.analysed = false;
            return updated;
          });

          await dbPut(entry.key, reports);
        }

        ok({
          success: true,
          analysed: false,
          message: 'Saved locally. Press Upload to sync with Google Sheets.'
        });
        return;
      }

      if (!isAuth) {
        const cached = await dbGet(key);
        if (cached !== null) {
          ok(cached);
          return;
        }
      }

      const data = await requestServer();

      if (!isAuth) await dbPut(key, data);
      ok(data);

    } catch (error) {
      if (!isAuth) {
        try {
          const cached = await dbGet(key);
          if (cached !== null) {
            ok(cached);
            return;
          }
        } catch (_) {}
      }
      bad(error);
    }
  })();
}

function mergeRowsByKey(existing, incoming, keys) {
  const map = new Map();

  (Array.isArray(existing) ? existing : []).forEach(row => {
    const key = keys.map(k =>
      String(row && row[k] != null ? row[k] : '').trim()
    ).join('|');

    if (key.replace(/\|/g, '')) map.set(key, row);
  });

  (Array.isArray(incoming) ? incoming : []).forEach(row => {
    const key = keys.map(k =>
      String(row && row[k] != null ? row[k] : '').trim()
    ).join('|');

    if (key.replace(/\|/g, '')) {
      map.set(key, Object.assign({}, map.get(key) || {}, row));
    }
  });

  return Array.from(map.values());
}

async function downloadAllData() {
  if (!API_URL) {
    return alert('Please set API_URL in config.js first.');
  }

  const status = document.getElementById('syncStatus');
  if (status) status.textContent = 'Checking for new or changed data...';

  try {
    const snapshot = await dbGet('snapshot');
    const since = snapshot ? (await dbGet('lastSyncAt')) || '' : '';

    const res = await fetch(API_URL, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: JSON.stringify({
        action: 'sync',
        token: TOKEN,
        since
      })
    });

    const out = await res.json();
    if (!out.success) throw new Error(out.error || 'Sync failed.');

    const changes = out.data || {};
    const base = snapshot || {
      version: 2,
      targets: [],
      reports: [],
      finalReports: [],
      teams: []
    };

    base.targets = mergeRowsByKey(
      base.targets,
      changes.targets || [],
      ['Day', 'Team Name']
    );

    base.reports = mergeRowsByKey(
      base.reports,
      changes.reports || [],
      ['Timestamp']
    );

    if (Array.isArray(changes.teams) && changes.teams.length) {
      base.teams = changes.teams;
    }

    base.version = 2;
    base.exportedAt = changes.serverTime || new Date().toISOString();
    base.role = changes.role || base.role;
    base.username = changes.username || base.username;

    await dbPut('snapshot', base);
    await dbPut(
      'lastSyncAt',
      changes.serverTime || new Date().toISOString()
    );

    await dbPut(
      cacheKey('getAllTargets', [TOKEN]),
      base.targets
    );

    const affected = new Map();

    (changes.reports || []).forEach(row => {
      const key = String(row.Day || '') + '|' +
        String(row['Team Name'] || '');

      affected.set(key, {
        day: String(row.Day || ''),
        team: String(row['Team Name'] || '')
      });
    });

    const pending = (await dbGet('pending:analysis')) || [];
    const pendingTimestamps = new Set(
      pending
        .filter(x => x.functionName === 'saveAnalysis')
        .map(x => String(x.args[1]))
    );

    for (const item of affected.values()) {
      const r = await fetch(API_URL, {
        method: 'POST',
        headers: {'Content-Type': 'text/plain;charset=utf-8'},
        body: JSON.stringify({
          action: 'call',
          functionName: 'getReports',
          args: [TOKEN, item.day, item.team]
        })
      });

      const rp = await r.json();
      if (!rp.success) {
        throw new Error(rp.error || 'Reports refresh failed.');
      }

      const key = cacheKey(
        'getReports',
        [TOKEN, item.day, item.team]
      );

      const oldRows = (await dbGet(key)) || [];

      const safeIncoming = (rp.data || []).filter(row =>
        !pendingTimestamps.has(String(row.timestamp))
      );

      const merged = mergeRowsByKey(
        oldRows,
        safeIncoming,
        ['timestamp']
      );

      await dbPut(key, merged);
    }

    const fr = await fetch(API_URL, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: JSON.stringify({
        action: 'call',
        functionName: 'getFinalReports',
        args: [TOKEN, '', '']
      })
    });

    const fp = await fr.json();

    if (fp.success) {
      await dbPut(
        cacheKey('getFinalReports', [TOKEN, '', '']),
        fp.data
      );
    }

    if (status) {
      status.textContent = changes.initial
        ? 'Initial download complete. ' +
          base.targets.length + ' targets and ' +
          base.reports.length + ' reports saved locally.'
        : 'Sync complete. ' +
          (changes.targets || []).length + ' changed targets and ' +
          (changes.reports || []).length + ' changed reports received.';
    }

  } catch (e) {
    if (status) status.textContent = 'Download failed: ' + e.message;
  }
}

async function uploadAllData() {
  if (!API_URL) {
    return alert('Please set API_URL in config.js first.');
  }

  const status = document.getElementById('syncStatus');
  if (status) status.textContent = 'Uploading offline analysis...';

  try {
    const queue = (await dbGet('pending:analysis')) || [];

    if (!queue.length) {
      if (status) {
        status.textContent = 'There is no pending offline data to upload.';
      }
      return;
    }

    for (const item of queue) {
      const replay = await fetch(API_URL, {
        method: 'POST',
        headers: {'Content-Type': 'text/plain;charset=utf-8'},
        body: JSON.stringify({
          action: 'call',
          functionName: item.functionName,
          args: item.args
        })
      });

      const payload = await replay.json();

      if (!payload.success) {
        throw new Error(payload.error || 'Queued update failed.');
      }
    }

    await dbPut('pending:analysis', []);

    if (status) {
      status.textContent = 'Offline analysis uploaded. Checking for changes...';
    }

    await downloadAllData();

  } catch (e) {
    if (status) {
      status.textContent =
        'Upload failed: ' + e.message +
        '. Offline queue has been retained.';
    }
  }
}

function showError(error) {
  const message = error && error.message
    ? error.message
    : String(error || 'An unexpected error occurred.');

  alert(message);
}
// LOGIN

function loginUser() {
  const username = document.getElementById('username').value.trim();
  const pin = document.getElementById('pin').value.trim();
  const errorBox = document.getElementById('loginError');
  const button = document.getElementById('loginButton');

  errorBox.textContent = '';

  if (!username || !pin) {
    errorBox.textContent = 'Please enter username and PIN.';
    return;
  }

  button.disabled = true;
  button.textContent = 'Please wait...';

  serverCall(
    'login',
    [username, pin],
    function(result) {
      button.disabled = false;
      button.textContent = 'Login';

      TOKEN = result.token;

      USER = {
        username: result.username,
        name: result.name,
        role: result.role
      };

      openApplication();
    },
    function(error) {
      button.disabled = false;
      button.textContent = 'Login';
      errorBox.textContent = error.message || 'Login failed.';
    }
  );
}

function openApplication() {
  document.getElementById('loginPage').classList.add('hidden');
  document.getElementById('appPage').classList.remove('hidden');

  document.getElementById('userDisplay').textContent =
    USER.name + ' (' + USER.role + ')';

  serverCall('getAppData', [TOKEN], function(data) {
    TEAMS = data.teams || [];
    DAYS = data.days || DAYS;

    fillSelect('targetDay', DAYS, 'Select Day');
    fillSelect('analysisDay', DAYS, 'Select Day');
    fillSelect('finalDay', DAYS, 'Select Day');
    fillSelect('analysisTeam', TEAMS, 'Select Team');

    document.getElementById('finalGrouping').value =
      String(USER.role).toUpperCase() === 'UCMO'
        ? 'AIC Wise'
        : 'Team Wise';

    loadAllTargets();
  });
}

function logoutUser() {
  const oldToken = TOKEN;

  TOKEN = '';
  USER = {};

  document.getElementById('appPage').classList.add('hidden');
  document.getElementById('loginPage').classList.remove('hidden');

  document.getElementById('pin').value = '';
  document.getElementById('username').value = '';

  if (oldToken && API_URL) {
    fetch(API_URL, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: JSON.stringify({
        action: 'call',
        functionName: 'logout',
        args: [oldToken]
      })
    }).catch(error => console.warn('Logout:', error));
  }
}


// NAVIGATION

function showTab(tab, button) {
  ['targets', 'analysis', 'final'].forEach(name => {
    document.getElementById(name + 'Tab').classList.add('hidden');
  });

  document.getElementById(tab + 'Tab').classList.remove('hidden');

  document.querySelectorAll('nav button').forEach(btn => {
    btn.classList.remove('active');
  });

  button.classList.add('active');

  if (tab === 'targets') loadAllTargets();
  if (tab === 'analysis') loadReports();
  if (tab === 'final') loadFinalReports();
}

function fillSelect(id, values, firstLabel) {
  const select = document.getElementById(id);

  select.innerHTML = '';

  const first = document.createElement('option');
  first.value = '';
  first.textContent = firstLabel;
  select.appendChild(first);

  values.forEach(value => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    select.appendChild(option);
  });
}


// TARGET MANAGEMENT

const TARGET_COLUMNS = [
  'Day',
  'Team Name',
  'House Target',
  'Children Target',
  'School Target',
  'MMP Target',
  'SMC/PMC Target',
  'Vaccine Received',
  'Blue Capsules Received',
  'Red Capsules Received',
  'NA Target'
];

const TARGET_NUMERIC_COLUMNS = TARGET_COLUMNS.slice(2);

function normalizeTargetDay(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/^day/, '');
}

function loadAllTargets() {
  const selectedDay = document.getElementById('targetDay').value;
  const container = document.getElementById('targetsTable');

  if (!selectedDay) {
    container.innerHTML =
      '<div class="empty">Please select a Day.</div>';
    return;
  }

  container.innerHTML =
    '<div class="empty">Loading targets...</div>';

  serverCall('getAllTargets', [TOKEN], function(rows) {
    if (!Array.isArray(rows)) rows = [];

    const filteredRows = rows.filter(row =>
      normalizeTargetDay(row.Day) === normalizeTargetDay(selectedDay)
    );

    if (!filteredRows.length) {
      container.innerHTML =
        '<div class="empty">No targets found for ' +
        escapeHtml(selectedDay) + '.</div>';
      return;
    }

    const role = String(USER.role || '').trim().toUpperCase();

    if (role === 'UCMO') {
      renderUCMOTargets(filteredRows, selectedDay);
    } else {
      renderAICTargets(filteredRows, selectedDay);
    }

  }, function(error) {
    container.innerHTML =
      '<div class="empty">Unable to load targets: ' +
      escapeHtml(error && error.message ? error.message : error) +
      '</div>';
  });
}

function renderAICTargets(rows, day) {
  const sorted = sortTargetTeams(rows);
  const totals = calculateTargetTotals(sorted);

  document.getElementById('targetsTable').innerHTML =
    '<div class="target-group">' +
      '<div class="target-group-heading">' +
        escapeHtml(USER.username) + ' — ' +
        escapeHtml(day) +
      '</div>' +
      createTargetTable(sorted, totals, 'AIC TOTAL') +
    '</div>';
}

function renderUCMOTargets(rows, day) {
  const groups = {
    AIC1: [],
    AIC2: [],
    AIC3: [],
    AIC4: []
  };

  rows.forEach(row => {
    const teamNo = parseInt(
      String(row['Team Name'] || '').replace(/\D/g, ''),
      10
    );

    let aic = '';

    if (teamNo >= 1 && teamNo <= 5) {
      aic = 'AIC1';
    } else if (teamNo >= 6 && teamNo <= 10) {
      aic = 'AIC2';
    } else if (teamNo >= 11 && teamNo <= 15) {
      aic = 'AIC3';
    } else if (teamNo >= 16 && teamNo <= 20) {
      aic = 'AIC4';
    }

    if (aic) groups[aic].push(row);
  });

  let html = '';
  let allRows = [];

  ['AIC1', 'AIC2', 'AIC3', 'AIC4'].forEach(aic => {
    if (!groups[aic].length) return;

    const teamRows = sortTargetTeams(groups[aic]);
    allRows = allRows.concat(teamRows);

    const totals = calculateTargetTotals(teamRows);

    html +=
      '<div class="target-group">' +
        '<div class="target-group-heading">' +
          escapeHtml(aic) + ' — ' + escapeHtml(day) +
        '</div>' +
        createTargetTable(teamRows, totals, aic + ' TOTAL') +
      '</div>';
  });

  const grandTotals = calculateTargetTotals(allRows);

  html +=
    '<div class="target-group">' +
      '<div class="target-group-heading">GRAND TOTAL — ' +
        escapeHtml(day) +
      '</div>' +
      createTargetTable([], grandTotals, 'GRAND TOTAL') +
    '</div>';

  document.getElementById('targetsTable').innerHTML = html;
}

function sortTargetTeams(rows) {
  return rows.slice().sort((a, b) => {
    const x = parseInt(
      String(a['Team Name'] || '').replace(/\D/g, ''),
      10
    );

    const y = parseInt(
      String(b['Team Name'] || '').replace(/\D/g, ''),
      10
    );

    return (x || 0) - (y || 0);
  });
}

function calculateTargetTotals(rows) {
  const totals = {};

  TARGET_NUMERIC_COLUMNS.forEach(field => {
    totals[field] = 0;
  });

  rows.forEach(row => {
    TARGET_NUMERIC_COLUMNS.forEach(field => {
      const value = Number(row[field]);

      if (Number.isFinite(value)) {
        totals[field] += value;
      }
    });
  });

  return totals;
}

function createTargetTable(rows, totals, totalLabel) {
  let html = '<div class="table-wrap"><table><thead><tr>';

  TARGET_COLUMNS.forEach(field => {
    html += '<th>' + escapeHtml(field) + '</th>';
  });

  html += '</tr></thead><tbody>';

  rows.forEach(row => {
    html += '<tr>';

    TARGET_COLUMNS.forEach(field => {
      html += '<td>' +
        escapeHtml(displayValue(row[field])) +
        '</td>';
    });

    html += '</tr>';
  });

  html += '<tr class="total-row">';
  html += '<td colspan="2">' + escapeHtml(totalLabel) + '</td>';

  TARGET_NUMERIC_COLUMNS.forEach(field => {
    const value = totals[field] || 0;

    html += '<td>' +
      escapeHtml(
        Number.isInteger(value)
          ? String(value)
          : value.toFixed(2)
      ) +
      '</td>';
  });

  html += '</tr></tbody></table></div>';

  return html;
}


// REPORT ANALYSIS

function loadReports() {
  const day = document.getElementById('analysisDay').value.trim();
  const team = document.getElementById('analysisTeam').value.trim();

  const container = document.getElementById('reportsContainer');

  if (!day || !team) {
    container.innerHTML =
      '<div class="empty">Please enter both Day and Team.</div>';
    return;
  }

  container.innerHTML =
    '<div class="empty">Loading reports...</div>';

  serverCall(
    'getReports',
    [TOKEN, day, team],
    function(reports) {
      renderReports(reports || []);
    },
    function(error) {
      container.innerHTML =
        '<div class="empty">Unable to load reports: ' +
        escapeHtml(error.message || error) +
        '</div>';
    }
  );
}

function getWastagePercentage(report, fieldName) {
  const field = (report.fields || []).find(item =>
    item.name === fieldName
  );

  if (!field) return '';

  return field.percentage === null ||
         field.percentage === undefined ||
         field.percentage === ''
    ? ''
    : field.percentage;
}

function renderReports(reports) {
  const container = document.getElementById('reportsContainer');

  if (!Array.isArray(reports)) reports = [];

  if (!reports.length) {
    container.innerHTML =
      '<div class="empty">No reports found for this selection.</div>';
    return;
  }

  window.currentReports = reports;

  container.innerHTML = reports.map((report, reportIndex) => {
    const statusClass = report.analysed ? 'status done' : 'status';
    const statusText = report.analysed ? 'Fully Analysed' : 'Pending';

    if (report.analysed) {
      return `
        <div class="report-card">
          <div class="report-heading">
            <div>
              ${escapeHtml(report.day)} |
              ${escapeHtml(report.teamName)}
            </div>
            <span class="status done">Fully Analysed</span>
          </div>
        </div>
      `;
    }

    const fields = Array.isArray(report.fields) ? report.fields : [];

    const hiddenFieldsHtml = fields
      .filter(field => HIDDEN_REPORT_FIELDS.includes(field.name))
      .map(field => `
        <input
          type="hidden"
          class="editable-report-value"
          data-field="${escapeHtml(field.name)}"
          value="${field.value === '' || field.value == null
            ? ''
            : escapeHtml(field.value)}">
      `).join('');

    // Only show fields returned by the server, excluding hidden fields.
    const visibleFields = fields.filter(field =>
      !HIDDEN_REPORT_FIELDS.includes(field.name)
    );

    const fieldsHtml = visibleFields.map((field, fieldIndex) => `
      <div class="analysis-item">
        <input
          type="checkbox"
          id="check_${reportIndex}_${fieldIndex}"
          data-report="${reportIndex}"
          data-field="${escapeHtml(field.name)}"
          ${field.checked ? 'checked' : ''}>

        <div class="analysis-content">
          <div class="analysis-name">
            ${escapeHtml(field.name)}
          </div>

          <div class="analysis-value">
            <input
              type="number"
              min="0"
              step="any"
              class="editable-report-value"
              data-field="${escapeHtml(field.name)}"
              value="${field.value === '' || field.value == null
                ? ''
                : escapeHtml(field.value)}"
              placeholder="Enter value"
              ${READ_ONLY_ANALYSIS_FIELDS.includes(field.name)
                ? 'readonly'
                : ''}
              oninput="recalculateReturnedAnalysis(this)">

            ${field.name === 'Vaccine Returned'
              ? `<div class="vaccine-warning"
                   id="vaccineWarning${reportIndex}"></div>`
              : ''}

          </div>

          ${field.percentage !== '' &&
            field.percentage !== null &&
            field.percentage !== undefined
              ? `<div class="analysis-percent"
                   data-percent-for="${escapeHtml(field.name)}">
                   Percentage: ${escapeHtml(displayValue(field.percentage))}%
                 </div>`
              : ''
          }
        </div>
      </div>
    `).join('');

    const wastagePercentHtml = WASTAGE_PERCENTAGE_FIELDS.map(item => {
      const percentage = getWastagePercentage(report, item.name);

      if (percentage === '') return '';

      return `
        <div class="analysis-item wastage-percentage">
          <div class="analysis-content">
            <div class="analysis-name">
              ${escapeHtml(item.label)}
            </div>
            <div class="analysis-percent">
              ${escapeHtml(displayValue(percentage))}%
            </div>
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="report-card" id="reportCard${reportIndex}">

        <div class="report-heading">
          <div>
            ${escapeHtml(report.day)} |
            ${escapeHtml(report.teamName)}

            <div style="font-size:11px;font-weight:normal;margin-top:4px;">
              Timestamp: ${escapeHtml(report.timestamp)}
            </div>
          </div>

          <span class="${statusClass}">${statusText}</span>
        </div>

        <div class="report-body">

          ${hiddenFieldsHtml}

          <div class="analysis-grid">
            ${fieldsHtml}
            ${wastagePercentHtml}
          </div>

          <div class="action-row">
            <button class="success"
              onclick="saveReportAnalysis(${reportIndex})">
              Save Analysis
            </button>
          </div>

          <div id="analysisStatus${reportIndex}"></div>

        </div>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.report-card').forEach(card => {
    updateVaccineWarning(card);
  });
}

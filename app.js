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
  {
    name: 'Vaccine Wastage',
    label: 'Vaccine Wastage %'
  },
  {
    name: 'Blue Wastage',
    label: 'Blue Wastage %'
  },
  {
    name: 'Red Wastage',
    label: 'Red Wastage %'
  }
];


// SERVER CALL HELPER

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
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE, {keyPath:'key'});
    };
    req.onsuccess = () => { LOCAL_DB = req.result; resolve(LOCAL_DB); };
    req.onerror = () => reject(req.error || new Error('Local database could not be opened.'));
  });
}
function dbPut(key, value) {
  return openLocalDB().then(db => new Promise((resolve,reject) => {
    const tx=db.transaction(DB_STORE,'readwrite'); tx.objectStore(DB_STORE).put({key,value,updatedAt:new Date().toISOString()});
    tx.oncomplete=resolve; tx.onerror=()=>reject(tx.error);
  }));
}
function dbGet(key) {
  return openLocalDB().then(db => new Promise((resolve,reject) => {
    const req=db.transaction(DB_STORE,'readonly').objectStore(DB_STORE).get(key);
    req.onsuccess=()=>resolve(req.result ? req.result.value : null); req.onerror=()=>reject(req.error);
  }));
}
function dbAll() {
  return openLocalDB().then(db => new Promise((resolve,reject) => {
    const req=db.transaction(DB_STORE,'readonly').objectStore(DB_STORE).getAll();
    req.onsuccess=()=>resolve(req.result || []); req.onerror=()=>reject(req.error);
  }));
}
function cacheKey(functionName,args) { return 'call:' + functionName + ':' + JSON.stringify((args||[]).slice(1)); }

function serverCall(functionName, args, success, failure) {
  const ok = success || function(){};
  const bad = failure || showError;
  const key = cacheKey(functionName, args);

  // Login and logout must contact the server.
  const isAuth = functionName === 'login' || functionName === 'logout';

  async function requestServer() {
    if (!API_URL) {
      throw new Error('API_URL is not configured in config.js.');
    }

    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {'Content-Type':'text/plain;charset=utf-8'},
      body: JSON.stringify({
        action:'call',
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

      // SAVE ANALYSIS: Local DB first, no automatic Sheets upload.
      if (functionName === 'saveAnalysis') {

        const queue = (await dbGet('pending:analysis')) || [];

        queue.push({
          functionName,
          args,
          queuedAt: new Date().toISOString()
        });

        await dbPut('pending:analysis', queue);

        // Update cached reports with locally edited values.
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

      // All normal data reads: Local DB first.
      if (!isAuth) {
        const cached = await dbGet(key);

        if (cached !== null) {
          ok(cached);
          return;
        }
      }

      // If no local copy exists, fetch once and save it locally.
      const data = await requestServer();

      if (!isAuth) {
        await dbPut(key, data);
      }

      ok(data);

    } catch (error) {

      // If server fails, use the existing local copy.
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


async function downloadAllData() {
  if (!API_URL) return alert('Please set API_URL in config.js first.');
  const status=document.getElementById('syncStatus'); status.textContent='Downloading spreadsheet data...';
  try {
    const res=await fetch(API_URL,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({action:'export',token:TOKEN})});
    const out=await res.json(); if(!out.success) throw new Error(out.error || 'Download failed.');
    await dbPut('snapshot',out.data);
    await dbPut(cacheKey('getAllTargets',[TOKEN]),out.data.targets || []);
    // Pre-cache the same filtered report responses used by the existing screens.
    const teamList=out.data.teams || TEAMS || [];
    for (const day of DAYS) {
      for (const team of teamList) {
        const r=await fetch(API_URL,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({action:'call',functionName:'getReports',args:[TOKEN,day,team]})});
        const p=await r.json(); if(p.success) await dbPut(cacheKey('getReports',[TOKEN,day,team]),p.data);
      }
    }
    const fr=await fetch(API_URL,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({action:'call',functionName:'getFinalReports',args:[TOKEN,'','']})});
    const fp=await fr.json(); if(fp.success) await dbPut(cacheKey('getFinalReports',[TOKEN,'','']),fp.data);
    status.textContent='Download complete. ' + (out.data.targets||[]).length + ' targets and ' + (out.data.reports||[]).length + ' reports stored locally.';
  } catch(e) { status.textContent='Download failed: '+e.message; }
}

async function uploadAllData() {
  if (!API_URL) return alert('Please set API_URL in config.js first.');
  const status=document.getElementById('syncStatus'); status.textContent='Preparing local upload...';
  try {
    const snapshot=await dbGet('snapshot');
    if (!snapshot) throw new Error('No local backup found. Press Download first to create a complete local copy.');
    const queue=(await dbGet('pending:analysis')) || [];
    // Upload snapshot first, then replay queued edits so newer offline edits win.
    const response=await fetch(API_URL,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({action:'import',token:TOKEN,data:snapshot})});
    const payload=await response.json(); if(!payload.success) throw new Error(payload.error || 'Upload failed.');
    for (const item of queue) {
      const replay=await fetch(API_URL,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({action:'call',functionName:item.functionName,args:item.args})});
      const replayPayload=await replay.json(); if(!replayPayload.success) throw new Error(replayPayload.error || 'Queued update failed.');
    }
    await dbPut('pending:analysis',[]);
    status.textContent='Upload complete. '+JSON.stringify(payload.data);
    await downloadAllData();
  } catch(e) { status.textContent='Upload failed: '+e.message; }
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
  serverCall('logout', [TOKEN], function() {
    TOKEN = '';
    USER = {};

    document.getElementById('appPage').classList.add('hidden');
    document.getElementById('loginPage').classList.remove('hidden');

    document.getElementById('pin').value = '';
    document.getElementById('username').value = '';
  });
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
      normalizeTargetDay(row.Day) ===
      normalizeTargetDay(selectedDay)
    );

    if (!filteredRows.length) {
      container.innerHTML =
        '<div class="empty">No targets found for ' +
        escapeHtml(selectedDay) + '.</div>';
      return;
    }

    const role = String(USER.role || '')
      .trim()
      .toUpperCase();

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

    if (aic) {
      groups[aic].push(row);
    }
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

  if (!reports.length) {
    container.innerHTML =
      '<div class="empty">No reports found for this selection.</div>';
    return;
  }

  container.innerHTML = reports.map((report, reportIndex) => {
    const statusClass = report.analysed ? 'status done' : 'status';
    const statusText = report.analysed ? 'Fully Analysed' : 'Pending';
    // Fully analysed report: show status only, no analysis fields.
if (report.analysed) {
  return `
    <div class="report-card">
      <div class="report-heading">
        <div>
          ${escapeHtml(report.day)} |
          ${escapeHtml(report.teamName)}
        </div>

        <span class="status done">
          Fully Analysed
        </span>
      </div>
    </div>
  `;
}

    const hiddenFieldsHtml = (report.fields || [])
  .filter(field => HIDDEN_REPORT_FIELDS.includes(field.name))
  .map(field => `
    <input
      type="hidden"
      class="editable-report-value"
      data-field="${escapeHtml(field.name)}"
      value="${field.value === '' || field.value === null || field.value === undefined ? '' : escapeHtml(field.value)}">
  `).join('');

    const fieldsHtml = visibleFields.map((field, fieldIndex) => `
      <div class="analysis-item">
        <input type="checkbox"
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
  value="${field.value === '' || field.value === null || field.value === undefined ? '' : escapeHtml(field.value)}"
  placeholder="Enter value"
  ${READ_ONLY_ANALYSIS_FIELDS.includes(field.name) ? 'readonly' : ''}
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

  window.currentReports = reports;
  container.querySelectorAll('.report-card').forEach(card => {
  updateVaccineWarning(card);
});
}

function updateVaccineWarning(card) {

  function getValue(fieldName) {
    const input = Array.from(
      card.querySelectorAll('.editable-report-value')
    ).find(el => el.dataset.field.trim() === fieldName);

    return input ? (parseFloat(input.value) || 0) : 0;
  }

  const totalCovered =
    getValue('HH Children Covered at 1st Visit') +
    getValue('NA Covered') +
    getValue('School Children Covered') +
    getValue('Guest Covered') +
    getValue('Covered in Streets');

  const vaccineUsed = getValue('Vaccine Used');

  const warning = card.querySelector('.vaccine-warning');

  if (!warning) return;

  if (vaccineUsed < totalCovered) {
    warning.textContent =
      'انتباہ: ویکسین کا استعمال بچوں کی کل کوریج سے کم نہیں ہو سکتا۔';
  } else {
    warning.textContent = '';
  }
}

function recalculateReturnedAnalysis(input) {

  const card = input.closest('.report-card');
  if (!card) return;

  const changedField = input.dataset.field;

  // GET INPUT BY EXACT FIELD NAME
  function getInput(fieldName) {
    return Array.from(
      card.querySelectorAll('.editable-report-value')
    ).find(el => el.dataset.field === fieldName);
  }

  function getNumber(fieldName) {
    const el = getInput(fieldName);
    return el ? (Number(el.value) || 0) : 0;
  }

  // 1. STILL NA = NA TARGET - NA COVERED
  const naFields = [
    'NA Target / Children Not Available',
    'NA Covered'
  ];

  if (naFields.includes(changedField)) {

    const naTarget = getInput(
      'NA Target / Children Not Available'
    );

    const naCovered = getInput('NA Covered');
    const stillNA = getInput('Still NA');

    if (naTarget && naCovered && stillNA) {
      stillNA.value = Math.max(
        0,
        getNumber('NA Target / Children Not Available') -
        getNumber('NA Covered')
      );
    }
  }


  
// 3. AUTOMATIC USED / RETURNED CALCULATIONS
const returnCalculations = [
  {
    received: 'Vaccine Received',
    used: 'Vaccine Used',
    returned: 'Vaccine Returned'
  },
  {
    received: 'Blue Capsules Received',
    used: 'Blue Capsules Used',
    returned: 'Blue Capsules Returned'
  },
  {
    received: 'Red Capsules Received',
    used: 'Red Capsules Used',
    returned: 'Red Capsules Returned'
  }
];

returnCalculations.forEach(item => {

  const receivedInput = getInput(item.received);
  const usedInput = getInput(item.used);
  const returnedInput = getInput(item.returned);

  if (!receivedInput || !usedInput || !returnedInput) {
    return;
  }

  const received = Number(receivedInput.value) || 0;

  // RETURN CHANGE → USED CHANGE
  if (changedField === item.returned) {

    const returned = Number(returnedInput.value) || 0;

    usedInput.value = Math.max(0, received - returned);

  } else {

    // USED CHANGE → RETURNED CHANGE
    const used = Number(usedInput.value) || 0;

    returnedInput.value = Math.max(0, received - used);
  }
});
updateVaccineWarning(card);
  // 4. LIVE PERCENTAGE CALCULATIONS
  const percentagePairs = [
    {
      numerator: 'Houses Covered',
      denominator: 'Target Houses'
    },
    {
      numerator: 'Children Recorded',
      denominator: 'Target Children'
    },
    {
      numerator: 'NA Covered',
      denominator: 'NA Target / Children Not Available'
    },
    {
      numerator: 'School Children Covered',
      denominator: 'School Children Target'
    },
    {
      numerator: 'MMP Covered',
      denominator: 'Target MMP'
    },
    {
      numerator: 'SMC/PMC Covered',
      denominator: 'SMC/PMC Target'
    }
  ];

  percentagePairs.forEach(item => {

    const numeratorInput = getInput(item.numerator);
    const denominatorInput = getInput(item.denominator);

    const percentageDisplay = Array.from(
      card.querySelectorAll('[data-percent-for]')
    ).find(el =>
      el.dataset.percentFor === item.numerator
    );

    if (!numeratorInput || !denominatorInput ||
        !percentageDisplay) {
      return;
    }

    const numerator = Number(numeratorInput.value) || 0;
    const denominator = Number(denominatorInput.value) || 0;

    const percentage = denominator > 0
      ? Math.round((numerator / denominator) * 10000) / 100
      : 0;

    percentageDisplay.textContent =
      'Percentage: ' + percentage + '%';
  });

}




function saveReportAnalysis(index) {
  const report = window.currentReports[index];
  const card = document.getElementById('reportCard' + index);

  if (!report || !card) return;

  const checkboxes = card.querySelectorAll(
    'input[type="checkbox"]'
  );

  const checkedFields = [];
  const uncheckedFields = [];

  checkboxes.forEach(box => {
    if (box.checked) {
      checkedFields.push(box.dataset.field);
    } else {
      uncheckedFields.push(box.dataset.field);
    }
  });

  // ONLY HIDDEN FIELDS AUTO-CHECK
  HIDDEN_REPORT_FIELDS.forEach(field => {
    if (!checkedFields.includes(field)) {
      checkedFields.push(field);
    }
  });

  const editedValues = {};

  card.querySelectorAll('.editable-report-value').forEach(input => {
    editedValues[input.dataset.field] = input.value;
  });

  const status = document.getElementById('analysisStatus' + index);

  status.textContent = 'Saving edited report and analysis...';
  status.className = '';

  serverCall(
    'saveAnalysis',
    [TOKEN, report.timestamp, checkedFields, editedValues],

    function(result) {

      if (result.analysed) {
        status.textContent =
          'FULLY ANALYSED. ' + result.message;

        status.className = 'success-message';

        loadReports();
        loadFinalReports();

      } else {

        const missing = Array.isArray(result.missingFields)
          ? result.missingFields
          : uncheckedFields;

        status.textContent =
          'PENDING. Remaining fields (' +
          missing.length + '): ' +
          (missing.length ? missing.join(', ') : 
          'Backend required fields do not match HTML fields.');

        status.className = 'error';
      }
    },

    function(error) {
      status.textContent =
        'Save failed: ' +
        (error.message || String(error));

      status.className = 'error';
    }
  );
}

// FINAL REPORTS

function loadFinalReports() {
  const day = document.getElementById('finalDay').value;
  const container = document.getElementById('finalTable');

  container.innerHTML =
    '<div class="empty">Loading final reports...</div>';

  serverCall(
    'getFinalReports',
    [TOKEN, day, ''],
    function(result) {

      if (!result || !Array.isArray(result.headers) ||
          !Array.isArray(result.groups)) {
        container.innerHTML =
          '<div class="empty">Final Reports response format is incorrect.</div>';
        return;
      }

      const visibleHeaders = result.headers.filter(header =>
  ![
    'Vaccine Required',
    'Vaccine Wastage',
    'Blue Required',
    'Blue Wastage',
    'Red Required',
    'Red Wastage',
    'Blue Capsules Used',
    'Red Capsules Used'
  ].includes(header)
);

      let groups = result.groups
        .filter(group =>
          group &&
          Array.isArray(group.reports) &&
          group.reports.length > 0
        );

      if (!groups.length) {
        container.innerHTML =
          '<div class="empty">No final reports found.</div>';
        return;
      }

      const isUCMO =
        String(USER.role || '').toUpperCase() === 'UCMO';

      // TOTAL ROW KI PEHCHAN
      function isTotalRow(row) {
        const name = String(row['Team Name'] || '').trim().toUpperCase();

        return name === 'TOTAL' ||
               name.includes('TOTAL') ||
               name === 'ALL AICS';
      }

      // TOTAL ROW STYLE
      function createFinalTargetTable(rows, columns) {
        let html = '<table><thead><tr>';

        columns.forEach(column => {
          html += '<th>' + escapeHtml(column) + '</th>';
        });

        html += '</tr></thead><tbody>';

        rows.forEach(row => {
          const total = isTotalRow(row);

          html += '<tr' + (total ? ' class="total-row"' : '') + '>';

          columns.forEach(column => {
            html += '<td>' +
              escapeHtml(displayValue(row[column])) +
              '</td>';
          });

          html += '</tr>';
        });

        html += '</tbody></table>';
        return html;
      }

      if (isUCMO) {

        // ALL AICS GRAND TOTAL KO ALAG GROUP SE NIKALEIN
        const grandGroupIndex = groups.findIndex(group =>
          String(group.aic).trim().toUpperCase() === 'ALL AICS'
        );

        let grandTotalRows = [];

        if (grandGroupIndex !== -1) {
          grandTotalRows = groups[grandGroupIndex].reports;
          groups.splice(grandGroupIndex, 1);
        }

        // GRAND TOTAL AAKHRI AIC TABLE MEIN SHAMIL KAREIN
        if (grandTotalRows.length && groups.length) {
          groups[groups.length - 1].reports.push(...grandTotalRows);
        }

      } else {

        // AIC KI TAMAM TEAM TABLES KO EK TABLE BANAYEIN
        const allRows = [];
        let totalRows = [];

        groups.forEach(group => {
          group.reports.forEach(row => {
            if (isTotalRow(row)) {
              totalRows.push(row);
            } else {
              allRows.push(row);
            }
          });
        });

        if (totalRows.length) {
          allRows.push(...totalRows);
        }

        groups = allRows.length
          ? [{
              aic: USER.username + ' — Final Reports',
              reports: allRows
            }]
          : [];
      }

      if (!groups.length) {
        container.innerHTML =
          '<div class="empty">No final reports found.</div>';
        return;
      }

      container.innerHTML = groups.map(group => {

        return `
          <div class="target-group">

            <div class="target-group-heading">
              ${escapeHtml(group.aic)} — Final Reports
            </div>

            <div class="report-body">
              <div class="table-wrap">
                ${createFinalTargetTable(group.reports, visibleHeaders)}
              </div>
            </div>

          </div>
        `;
      }).join('');
    },
    function(error) {
      container.innerHTML =
        '<div class="empty">Unable to load Final Reports: ' +
        escapeHtml(error && error.message ? error.message : error) +
        '</div>';
    }
  );
}


// TABLE AND HTML HELPERS

function createTable(rows, columns) {
  let html = '<table><thead><tr>';

  columns.forEach(column => {
    html += '<th>' + escapeHtml(column) + '</th>';
  });

  html += '</tr></thead><tbody>';

  rows.forEach(row => {
    html += '<tr>';

    columns.forEach(column => {
      html += '<td>' +
        escapeHtml(displayValue(row[column])) +
        '</td>';
    });

    html += '</tr>';
  });

  html += '</tbody></table>';

  return html;
}


function displayValue(value) {
  if (value === null || value === undefined || value === '') {
    return '-';
  }

  return String(value);
}


function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

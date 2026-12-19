/**
 * DSA Management System – Backend (Google Apps Script + Google Sheets)
 * ---------------------------------------------------------------------
 * Database : the Google Sheet this script is bound to (tabs created by setup()).
 * Photos   : a private Google Drive folder ("DSA Photos"), one sub-folder per DSA.
 * API      : deployed as a Web App; the GitHub-hosted HTML calls it with POST.
 * Weekly   : runWeeklyIncentive() runs every Monday ~10 AM IST and emails
 *            eligible leads once only (they are locked as "Sent").
 *
 * First-time setup: see README.md → run setup() once from the editor.
 */

const APP = {
  TZ: 'Asia/Kolkata',
  TOKEN_HOURS: 12,
  ROLES: ['Admin', 'BackOffice', 'Employee'],
  DSA_STATUSES: ['Identified', 'Onboarding', 'Active', 'Inactive'],
  LEAD_STATUSES: ['New', 'Contacted', 'Follow-up', 'Feasibility Check', 'Installation Scheduled',
                  'Connection Done', 'Not Interested', 'Not Feasible', 'Cancelled', 'Duplicate Request'],
  CLOSED_LOST: ['Not Interested', 'Not Feasible', 'Cancelled', 'Duplicate Request'],
  CACHE_SECONDS: 21600,
  PHOTO_TYPES: ['Shop Front', 'Shop Location / Inside', 'Cheque', 'PAN Card', 'Aadhaar / ID', 'Agreement', 'Other'],
  MAX_PHOTO_BYTES: 6 * 1024 * 1024,
};

const SCHEMA = {
  Users: ['UserID', 'Username', 'Name', 'Role', 'Mobile', 'Email', 'Active', 'MustChangePassword',
          'PasswordHash', 'Salt', 'CreatedAt', 'LastLogin'],
  DSAs: ['DSACode', 'RefToken', 'Name', 'ShopName', 'Mobile', 'AltMobile', 'Email', 'Address', 'Area',
         'City', 'Pincode', 'Latitude', 'Longitude', 'PAN', 'BankName', 'AccountHolder', 'AccountNumber',
         'IFSC', 'UPI', 'EmployeeID', 'EmployeeName', 'Status', 'IdentifiedOn', 'OnboardedOn', 'Notes',
         'CreatedAt', 'CreatedBy', 'UpdatedAt', 'UpdatedBy'],
  Leads: ['LeadID', 'CreatedAt', 'Source', 'DSACode', 'DSAName', 'DSAShop', 'EmployeeID', 'EmployeeName',
          'CustomerName', 'Mobile', 'AltMobile', 'Email', 'Address', 'Area', 'City', 'Pincode',
          'ConnectionType', 'PreferredTime', 'CustomerNote', 'Status', 'CustomerUserID', 'PlanName', 'PlanAmount',
          'TotalPaid', 'PaymentMode', 'PendingPayment', 'ConnectionDate', 'Remarks', 'UpdatedAt',
          'UpdatedBy', 'IncentiveStatus', 'IncentiveBatchID', 'IncentiveSentAt', 'DSAIncentive',
          'EmpIncentive'],
  Photos: ['PhotoID', 'DSACode', 'Type', 'Caption', 'FileID', 'FileName', 'MimeType', 'UploadedBy',
           'UploadedByName', 'UploadedAt', 'ThumbFileID'],
  IncentiveBatches: ['BatchID', 'CreatedAt', 'CreatedBy', 'LeadCount', 'DSAIncentiveTotal',
                     'EmpIncentiveTotal', 'GrandTotal', 'EmailTo', 'EmailStatus', 'EmailedAt', 'LeadIDs'],
  Settings: ['Key', 'Value', 'Description'],
  AuditLog: ['Time', 'UserID', 'UserName', 'Action', 'Entity', 'EntityID', 'Details'],
};

// Columns stored as numbers. Every other column is stored as text.
const NUMERIC = {
  Leads: ['PlanAmount', 'TotalPaid', 'PendingPayment', 'DSAIncentive', 'EmpIncentive'],
  IncentiveBatches: ['LeadCount', 'DSAIncentiveTotal', 'EmpIncentiveTotal', 'GrandTotal'],
  DSAs: ['Latitude', 'Longitude'],
};

const DEFAULT_SETTINGS = [
  ['COMPANY_NAME', 'Satellite Netcom', 'Shown on the dashboard, QR posters and the lead form'],
  ['INCENTIVE_EMAIL', 'john@satellitenetcom.in', 'Weekly incentive email goes here (comma-separate several)'],
  ['INCENTIVE_CC', '', 'Optional CC for the weekly email'],
  ['DSA_RATE', '400', 'Incentive per activated subscriber for the DSA (Rs)'],
  ['EMP_RATE', '100', 'Incentive per activated subscriber for the mapped employee (Rs)'],
  ['HELPLINE', '', 'Customer helpline number printed on QR posters / lead form'],
  ['LEAD_FORM_URL', 'https://connect.satellitenetcom.in/', 'Customer form address put inside the QR codes'],
  ['PLANS', '', 'Comma-separated plan names for the dropdown (optional)'],
  ['PAYMENT_MODES', 'Cash,UPI,Cheque,Card,Bank Transfer,Online', 'Comma-separated payment modes'],
];
const EDITABLE_SETTINGS = DEFAULT_SETTINGS.map(function (s) { return s[0]; });

/* ===================================================================
 *  HTTP entry points
 * =================================================================== */

function doGet() {
  return json_({ ok: true, service: 'DSA Management API', time: now_() });
}

function doPost(e) {
  MEMO_ = {};
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'Bad request' });
  }
  const action = String(req.action || '');
  const payload = req.payload || {};
  try {
    if (PUBLIC_ACTIONS[action]) {
      return json_({ ok: true, data: PUBLIC_ACTIONS[action](payload) });
    }
    const route = PRIVATE_ACTIONS[action];
    if (!route) return json_({ ok: false, error: 'Unknown action: ' + action });
    const user = verifyToken_(req.token);
    if (!user) return json_({ ok: false, auth: false, error: 'Your session has expired. Please log in again.' });
    if (truthy_(user.MustChangePassword) && action !== 'changePassword') {
      return json_({ ok: false, mustChange: true, error: 'Please change your password first.' });
    }
    if (route.roles.indexOf(user.Role) < 0) {
      return json_({ ok: false, error: 'You do not have permission to do this.' });
    }
    return json_({ ok: true, data: route.fn(payload, user) });
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

const PUBLIC_ACTIONS = {
  login: login_,
  getDsaPublic: getDsaPublic_,
  submitLead: submitLead_,
};

const ALL = APP.ROLES;
const PRIVATE_ACTIONS = {
  bootstrap:        { roles: ALL, fn: bootstrap_ },
  changePassword:   { roles: ALL, fn: changePassword_ },
  saveDsa:          { roles: ['Admin', 'Employee'], fn: saveDsa_ },
  regenerateQr:     { roles: ['Admin'], fn: regenerateQr_ },
  createLead:       { roles: ['Admin', 'BackOffice'], fn: createLead_ },
  updateLead:       { roles: ['Admin', 'BackOffice'], fn: updateLead_ },
  listPhotos:       { roles: ALL, fn: listPhotos_ },
  getPhoto:         { roles: ALL, fn: getPhoto_ },
  getThumbs:        { roles: ALL, fn: getThumbs_ },
  uploadPhoto:      { roles: ALL, fn: uploadPhoto_ },
  deletePhoto:      { roles: ALL, fn: deletePhoto_ },
  saveUser:         { roles: ['Admin'], fn: saveUser_ },
  resetPassword:    { roles: ['Admin'], fn: resetPassword_ },
  saveSettings:     { roles: ['Admin'], fn: saveSettings_ },
  incentivePreview: { roles: ['Admin', 'BackOffice'], fn: function () { return incentivePreview_(); } },
  resendBatchEmail: { roles: ['Admin'], fn: function (p, u) { return sendBatchEmail_(String(p.BatchID || ''), u); } },
};

/* ===================================================================
 *  Auth
 * =================================================================== */

function login_(p) {
  const username = String(p.username || '').trim().toLowerCase();
  const password = String(p.password || '');
  if (!username || !password) throw new Error('Enter username and password.');
  const cache = CacheService.getScriptCache();
  const failKey = 'fail_' + username;
  const fails = Number(cache.get(failKey) || 0);
  if (fails >= 5) throw new Error('Too many failed attempts. Try again in 15 minutes.');

  const user = read_('Users').filter(function (u) { return String(u.Username).toLowerCase() === username; })[0];
  if (!user || !truthy_(user.Active) || hash_(password, user.Salt) !== user.PasswordHash) {
    cache.put(failKey, String(fails + 1), 900);
    throw new Error('Wrong username or password.');
  }
  cache.remove(failKey);
  withLock_(function () { write_('Users', user._row, { LastLogin: now_() }); });
  return { token: makeToken_(user), mustChange: truthy_(user.MustChangePassword), user: publicUser_(user) };
}

function changePassword_(p, u) {
  const oldPw = String(p.oldPassword || '');
  const newPw = String(p.newPassword || '');
  if (hash_(oldPw, u.Salt) !== u.PasswordHash) throw new Error('Current password is wrong.');
  checkPassword_(newPw);
  if (newPw === oldPw) throw new Error('New password must be different.');
  const salt = Utilities.getUuid();
  withLock_(function () {
    write_('Users', u._row, { PasswordHash: hash_(newPw, salt), Salt: salt, MustChangePassword: 'FALSE' });
  });
  audit_(u, 'Change password', 'User', u.UserID, '');
  return { ok: true };
}

function checkPassword_(pw) {
  if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) {
    throw new Error('Password must be at least 8 characters with letters and numbers.');
  }
}

function hash_(pw, salt) {
  let h = String(salt) + '|' + pw;
  for (let i = 0; i < 200; i++) {
    h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8));
  }
  return h;
}

function secret_() {
  const props = PropertiesService.getScriptProperties();
  let s = props.getProperty('TOKEN_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('TOKEN_SECRET', s); }
  return s;
}

function sign_(data) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(data, secret_()));
}

function makeToken_(u) {
  const body = Utilities.base64EncodeWebSafe(JSON.stringify({ u: u.UserID, exp: Date.now() + APP.TOKEN_HOURS * 3600e3 }), Utilities.Charset.UTF_8);
  return body + '.' + sign_(body);
}

function verifyToken_(token) {
  if (!token || String(token).indexOf('.') < 0) return null;
  const parts = String(token).split('.');
  if (sign_(parts[0]) !== parts[1]) return null;
  let data;
  try {
    data = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
  } catch (e) { return null; }
  if (!data.exp || data.exp < Date.now()) return null;
  const user = read_('Users').filter(function (x) { return x.UserID === data.u; })[0];
  if (!user || !truthy_(user.Active)) return null;
  return user;
}

function publicUser_(u) {
  return { UserID: u.UserID, Username: u.Username, Name: u.Name, Role: u.Role, Mobile: u.Mobile,
           Email: u.Email, Active: truthy_(u.Active), LastLogin: u.LastLogin, CreatedAt: u.CreatedAt };
}

/* ===================================================================
 *  Bootstrap – everything the dashboard needs, scoped by role
 * =================================================================== */

function bootstrap_(p, u) {
  const settings = settings_();
  let dsas = read_('DSAs');
  let leads = read_('Leads');
  const photos = read_('Photos');
  if (u.Role === 'Employee') {
    dsas = dsas.filter(function (d) { return d.EmployeeID === u.UserID; });
    leads = leads.filter(function (l) { return l.EmployeeID === u.UserID; });
  }
  const photoCount = {};
  photos.forEach(function (ph) { photoCount[ph.DSACode] = (photoCount[ph.DSACode] || 0) + 1; });
  dsas = dsas.map(function (d) {
    const o = dsaForRole_(d, u);
    o.PhotoCount = photoCount[d.DSACode] || 0;
    return o;
  });
  const users = u.Role === 'Employee'
    ? [publicUser_(u)]
    : read_('Users').map(publicUser_);
  return {
    me: publicUser_(u),
    settings: settings,
    lists: { roles: APP.ROLES, dsaStatuses: APP.DSA_STATUSES, leadStatuses: APP.LEAD_STATUSES,
             photoTypes: APP.PHOTO_TYPES, closedLost: APP.CLOSED_LOST },
    users: users,
    dsas: dsas,
    leads: leads.map(clean_),
    batches: u.Role === 'Admin' ? read_('IncentiveBatches').map(clean_) : [],
    serverTime: now_(),
  };
}

function dsaForRole_(d, u) {
  const o = clean_(d);
  if (u.Role === 'BackOffice') {
    ['PAN', 'BankName', 'AccountHolder', 'AccountNumber', 'IFSC', 'UPI'].forEach(function (k) { delete o[k]; });
  }
  return o;
}

/* ===================================================================
 *  DSAs
 * =================================================================== */

const DSA_FIELDS = ['Name', 'ShopName', 'Mobile', 'AltMobile', 'Email', 'Address', 'Area', 'City', 'Pincode',
                    'Latitude', 'Longitude', 'PAN', 'BankName', 'AccountHolder', 'AccountNumber', 'IFSC', 'UPI',
                    'Status', 'IdentifiedOn', 'OnboardedOn', 'Notes'];

function saveDsa_(p, u) {
  return withLock_(function () {
    const list = read_('DSAs');
    const existing = p.DSACode ? list.filter(function (d) { return d.DSACode === p.DSACode; })[0] : null;
    if (p.DSACode && !existing) throw new Error('DSA not found.');
    if (existing && u.Role === 'Employee' && existing.EmployeeID !== u.UserID) {
      throw new Error('This DSA is mapped to another employee.');
    }

    const rec = {};
    DSA_FIELDS.forEach(function (k) { if (p[k] !== undefined) rec[k] = str_(p[k]); });
    if (rec.PAN) rec.PAN = rec.PAN.toUpperCase();
    if (rec.IFSC) rec.IFSC = rec.IFSC.toUpperCase();
    const merged = Object.assign({}, existing || {}, rec);

    if (!merged.Name) throw new Error('DSA name is required.');
    if (!merged.ShopName) throw new Error('Shop / establishment name is required.');
    if (!isMobile_(merged.Mobile)) throw new Error('Enter a valid 10-digit mobile number for the DSA.');
    if (merged.Pincode && !/^\d{6}$/.test(merged.Pincode)) throw new Error('Pincode must be 6 digits.');
    if (merged.IFSC && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(merged.IFSC)) throw new Error('IFSC code looks wrong (e.g. SBIN0001234).');
    if (merged.PAN && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(merged.PAN)) throw new Error('PAN looks wrong (e.g. ABCDE1234F).');
    if (merged.Status && APP.DSA_STATUSES.indexOf(merged.Status) < 0) throw new Error('Invalid DSA status.');
    const dupe = list.filter(function (d) { return d.Mobile === merged.Mobile && (!existing || d.DSACode !== existing.DSACode); })[0];
    if (dupe) throw new Error('A DSA with this mobile already exists: ' + dupe.DSACode + ' (' + dupe.ShopName + ').');

    // Employee mapping: employees always own the DSAs they create; only Admin can (re)assign.
    let empId = existing ? existing.EmployeeID : u.UserID;
    if (u.Role === 'Admin' && p.EmployeeID) empId = String(p.EmployeeID);
    const emp = read_('Users').filter(function (x) { return x.UserID === empId; })[0];
    if (!emp || emp.Role !== 'Employee') throw new Error('Select the employee this DSA is mapped to.');
    rec.EmployeeID = emp.UserID;
    rec.EmployeeName = emp.Name;

    if (!merged.Status) rec.Status = 'Identified';
    if ((merged.Status === 'Onboarding' || merged.Status === 'Active') && !merged.OnboardedOn) rec.OnboardedOn = today_();
    rec.UpdatedAt = now_();
    rec.UpdatedBy = u.Name;

    let code;
    if (existing) {
      code = existing.DSACode;
      write_('DSAs', existing._row, rec);
      audit_(u, existing.EmployeeID !== rec.EmployeeID ? 'Reassign DSA' : 'Update DSA', 'DSA', code,
             existing.EmployeeID !== rec.EmployeeID ? existing.EmployeeID + ' -> ' + rec.EmployeeID : '');
    } else {
      code = nextId_('DSA', 'DSA', 4);
      rec.DSACode = code;
      rec.RefToken = refToken_();
      if (!rec.IdentifiedOn) rec.IdentifiedOn = today_();
      rec.CreatedAt = now_();
      rec.CreatedBy = u.Name;
      append_('DSAs', rec);
      audit_(u, 'Create DSA', 'DSA', code, rec.ShopName || '');
    }
    const saved = read_('DSAs').filter(function (d) { return d.DSACode === code; })[0];
    return dsaForRole_(saved, u);
  });
}

function regenerateQr_(p, u) {
  return withLock_(function () {
    const d = read_('DSAs').filter(function (x) { return x.DSACode === p.DSACode; })[0];
    if (!d) throw new Error('DSA not found.');
    const token = refToken_();
    write_('DSAs', d._row, { RefToken: token, UpdatedAt: now_(), UpdatedBy: u.Name });
    audit_(u, 'Regenerate QR', 'DSA', d.DSACode, 'Old QR disabled');
    return { DSACode: d.DSACode, RefToken: token };
  });
}

function refToken_() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 12);
}

/* ===================================================================
 *  Public lead form (customer scans the DSA's QR)
 * =================================================================== */

function getDsaPublic_(p) {
  const s = settings_();
  const d = dsaByRef_(p.ref);
  return {
    company: s.COMPANY_NAME, helpline: s.HELPLINE,
    shopName: d.ShopName, area: [d.Area, d.City].filter(String).join(', '),
    active: d.Status !== 'Inactive',
  };
}

function dsaByRef_(ref) {
  ref = String(ref || '').trim();
  const d = ref ? read_('DSAs').filter(function (x) { return x.RefToken === ref; })[0] : null;
  if (!d) throw new Error('This QR code is not valid. Please ask the shop for a new one.');
  return d;
}

function submitLead_(p) {
  if (p.website) return { leadId: 'OK', duplicate: false }; // honeypot – bots fill hidden fields
  const d = dsaByRef_(p.ref);
  if (d.Status === 'Inactive') {
    const hl = settings_().HELPLINE;
    throw new Error('This QR code is no longer active.' + (hl ? ' Please call ' + hl + '.' : ''));
  }
  const lead = leadInput_(p, true);
  const cache = CacheService.getScriptCache();
  const rk = 'lead_' + lead.Mobile;
  const n = Number(cache.get(rk) || 0);
  if (n >= 3) throw new Error('Too many requests from this number. Please try again later.');
  cache.put(rk, String(n + 1), 3600);

  return withLock_(function () {
    const leads = read_('Leads');
    // Guard only against an accidental double-tap: identical mobile + DSA + address within 2 minutes.
    const twoMinAgo = Utilities.formatDate(new Date(Date.now() - 120000), APP.TZ, 'yyyy-MM-dd HH:mm:ss');
    const same = leads.filter(function (l) {
      return l.Mobile === lead.Mobile && l.DSACode === d.DSACode && String(l.CreatedAt) >= twoMinAgo &&
             String(l.Address).toLowerCase() === lead.Address.toLowerCase();
    })[0];
    if (same) return { leadId: same.LeadID, repeat: 0 };
    // Every other submission is a NEW lead, even if this mobile already has open requests
    // (e.g. a customer asking for a second connection). Back office reviews it.
    const others = otherOpenLeads_(leads, lead.Mobile, null).length;
    const rec = newLead_(lead, d, 'QR');
    append_('Leads', rec);
    return { leadId: rec.LeadID, repeat: others };
  });
}

/** Other leads from the same mobile that are not closed-lost. */
function otherOpenLeads_(leads, mobile, exceptId) {
  return leads.filter(function (l) {
    return l.Mobile === mobile && l.LeadID !== exceptId && APP.CLOSED_LOST.indexOf(l.Status) < 0;
  });
}

function normUserId_(v) { return str_(v).replace(/\s+/g, '').toUpperCase(); }

function leadInput_(p, strict) {
  const o = {
    CustomerName: str_(p.CustomerName), Mobile: digits_(p.Mobile), AltMobile: digits_(p.AltMobile),
    Email: str_(p.Email), Address: str_(p.Address), Area: str_(p.Area), City: str_(p.City),
    Pincode: str_(p.Pincode), ConnectionType: str_(p.ConnectionType), PreferredTime: str_(p.PreferredTime),
    CustomerNote: str_(p.CustomerNote).slice(0, 500),
  };
  if (!o.CustomerName || o.CustomerName.length < 2) throw new Error('Please enter your name.');
  if (!isMobile_(o.Mobile)) throw new Error('Please enter a valid 10-digit mobile number.');
  if (o.AltMobile && !isMobile_(o.AltMobile)) throw new Error('Alternate mobile number is not valid.');
  if (o.Email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(o.Email)) throw new Error('Email address is not valid.');
  if (strict && !o.Address) throw new Error('Please enter your address.');
  if (o.Pincode && !/^\d{6}$/.test(o.Pincode)) throw new Error('Pincode must be 6 digits.');
  if (strict && !o.Pincode) throw new Error('Please enter your 6-digit pincode.');
  return o;
}

function newLead_(lead, d, source) {
  return Object.assign({}, lead, {
    LeadID: nextId_('LEAD', 'LD', 6), CreatedAt: now_(), Source: source,
    DSACode: d.DSACode, DSAName: d.Name, DSAShop: d.ShopName,
    EmployeeID: d.EmployeeID, EmployeeName: d.EmployeeName, Status: 'New',
  });
}

/* ===================================================================
 *  Leads – back office
 * =================================================================== */

function createLead_(p, u) {
  const lead = leadInput_(p, false);
  return withLock_(function () {
    const d = read_('DSAs').filter(function (x) { return x.DSACode === p.DSACode; })[0];
    if (!d) throw new Error('Select the DSA who brought this customer.');
    const rec = newLead_(lead, d, 'Manual');
    rec.Remarks = str_(p.Remarks);
    rec.UpdatedAt = now_();
    rec.UpdatedBy = u.Name;
    append_('Leads', rec);
    audit_(u, 'Create lead', 'Lead', rec.LeadID, 'DSA ' + d.DSACode);
    return clean_(read_('Leads').filter(function (l) { return l.LeadID === rec.LeadID; })[0]);
  });
}

const LEAD_EDITABLE = ['CustomerName', 'Mobile', 'AltMobile', 'Email', 'Address', 'Area', 'City', 'Pincode',
                       'ConnectionType', 'Status', 'CustomerUserID', 'PlanName', 'PlanAmount', 'TotalPaid', 'PaymentMode',
                       'PendingPayment', 'ConnectionDate', 'Remarks'];

function updateLead_(p, u) {
  return withLock_(function () {
    const leads = read_('Leads');
    const l = leads.filter(function (x) { return x.LeadID === p.LeadID; })[0];
    if (!l) throw new Error('Lead not found.');
    if (l.IncentiveStatus === 'Sent' && u.Role !== 'Admin') {
      throw new Error('Incentive for this lead has already been sent, so it is locked. Ask an Admin to change it.');
    }
    const rec = {};
    LEAD_EDITABLE.forEach(function (k) { if (p[k] !== undefined) rec[k] = str_(p[k]); });
    ['PlanAmount', 'TotalPaid', 'PendingPayment'].forEach(function (k) {
      if (rec[k] === undefined) return;
      if (rec[k] === '') return;
      const n = Number(rec[k]);
      if (!isFinite(n) || n < 0) throw new Error(k.replace(/([A-Z])/g, ' $1').trim() + ' must be a number of 0 or more.');
      rec[k] = n;
    });
    if (rec.Mobile !== undefined) rec.Mobile = digits_(rec.Mobile);
    if (rec.AltMobile !== undefined) rec.AltMobile = digits_(rec.AltMobile);
    if (rec.CustomerUserID !== undefined) rec.CustomerUserID = normUserId_(rec.CustomerUserID);
    if (l.IncentiveStatus === 'Sent' && rec.CustomerUserID !== undefined && rec.CustomerUserID !== normUserId_(l.CustomerUserID)) {
      throw new Error('User ID cannot be changed after the incentive was sent.');
    }
    const m = Object.assign({}, l, rec);
    if (!isMobile_(m.Mobile)) throw new Error('Customer mobile is not valid.');
    if (m.Status && APP.LEAD_STATUSES.indexOf(m.Status) < 0) throw new Error('Invalid status.');
    // User ID is the source of truth for a subscriber: one User ID = one lead = one incentive.
    if (m.CustomerUserID) {
      const uid = normUserId_(m.CustomerUserID);
      const clash = leads.filter(function (x) { return x.LeadID !== l.LeadID && normUserId_(x.CustomerUserID) === uid; })[0];
      if (clash) throw new Error('User ID ' + uid + ' is already on lead ' + clash.LeadID + ' (' + clash.CustomerName + '). Each connection needs its own User ID.');
    }
    if (m.Status === 'Connection Done') {
      if (!m.CustomerUserID) throw new Error('User ID is required for Connection Done.');
      if (!m.PlanName) throw new Error('Plan name is required for Connection Done.');
      if (m.PlanAmount === '' || !(Number(m.PlanAmount) > 0)) throw new Error('Plan amount is required for Connection Done.');
      if (m.TotalPaid === '') throw new Error('Total paid is required for Connection Done.');
      if (!m.PaymentMode) throw new Error('Payment mode is required for Connection Done.');
      if (m.PendingPayment === '') throw new Error('Pending payment is required for Connection Done (enter 0 if fully paid).');
      if (!m.ConnectionDate) rec.ConnectionDate = today_();
    }
    if (u.Role === 'Admin' && p.DSACode && p.DSACode !== l.DSACode) {
      if (l.IncentiveStatus === 'Sent') throw new Error('Cannot change the DSA after the incentive was sent.');
      const d = read_('DSAs').filter(function (x) { return x.DSACode === p.DSACode; })[0];
      if (!d) throw new Error('DSA not found.');
      Object.assign(rec, { DSACode: d.DSACode, DSAName: d.Name, DSAShop: d.ShopName, EmployeeID: d.EmployeeID, EmployeeName: d.EmployeeName });
    }
    // A lead marked "Not Eligible - Duplicate" that has since been corrected can be re-evaluated.
    if (l.IncentiveStatus && l.IncentiveStatus !== 'Sent') rec.IncentiveStatus = '';
    rec.UpdatedAt = now_();
    rec.UpdatedBy = u.Name;
    write_('Leads', l._row, rec);
    // First successful connection "activates" the DSA.
    if (m.Status === 'Connection Done') {
      const dsa = read_('DSAs').filter(function (x) { return x.DSACode === (rec.DSACode || l.DSACode); })[0];
      if (dsa && (dsa.Status === 'Identified' || dsa.Status === 'Onboarding')) {
        write_('DSAs', dsa._row, { Status: 'Active', OnboardedOn: dsa.OnboardedOn || today_(), UpdatedAt: now_(), UpdatedBy: 'System (first connection)' });
      }
    }
    const changes = Object.keys(rec).filter(function (k) { return k !== 'UpdatedAt' && k !== 'UpdatedBy' && String(rec[k]) !== String(l[k]); })
      .map(function (k) { return k + ': ' + l[k] + ' -> ' + rec[k]; }).join('; ');
    audit_(u, 'Update lead', 'Lead', l.LeadID, changes.slice(0, 1000));
    return clean_(read_('Leads').filter(function (x) { return x.LeadID === l.LeadID; })[0]);
  });
}

/* ===================================================================
 *  Photos (private Drive folder; served to the dashboard via the API)
 * =================================================================== */

function dsaAllowed_(code, u) {
  const d = read_('DSAs').filter(function (x) { return x.DSACode === code; })[0];
  if (!d) throw new Error('DSA not found.');
  if (u.Role === 'Employee' && d.EmployeeID !== u.UserID) throw new Error('This DSA is mapped to another employee.');
  return d;
}

function listPhotos_(p, u) {
  dsaAllowed_(p.DSACode, u);
  return read_('Photos').filter(function (x) { return x.DSACode === p.DSACode; }).map(clean_);
}

function getPhoto_(p, u) {
  const ph = read_('Photos').filter(function (x) { return x.PhotoID === p.PhotoID; })[0];
  if (!ph) throw new Error('Photo not found.');
  dsaAllowed_(ph.DSACode, u);
  const blob = DriveApp.getFileById(ph.FileID).getBlob();
  return { PhotoID: ph.PhotoID, dataUrl: 'data:' + (ph.MimeType || blob.getContentType()) + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
}

/** Small previews for many photos in one call (cached; full image comes from getPhoto). */
function getThumbs_(p, u) {
  const ids = (p.PhotoIDs || []).slice(0, 60).map(String);
  const photos = read_('Photos').filter(function (x) { return ids.indexOf(x.PhotoID) >= 0; });
  const allowed = {};
  const out = {};
  const cache = CacheService.getScriptCache();
  const hit = cache.getAll(photos.map(function (x) { return 'thumb_' + x.PhotoID; }));
  photos.forEach(function (ph) {
    if (!(ph.DSACode in allowed)) { try { dsaAllowed_(ph.DSACode, u); allowed[ph.DSACode] = true; } catch (e) { allowed[ph.DSACode] = false; } }
    if (!allowed[ph.DSACode]) return;
    let t = hit['thumb_' + ph.PhotoID];
    if (!t && ph.ThumbFileID) {
      try {
        t = 'data:image/jpeg;base64,' + Utilities.base64Encode(DriveApp.getFileById(ph.ThumbFileID).getBlob().getBytes());
        cache.put('thumb_' + ph.PhotoID, t, APP.CACHE_SECONDS);
      } catch (e) { t = ''; }
    }
    if (t) out[ph.PhotoID] = t;
  });
  return out;
}

function uploadPhoto_(p, u) {
  const d = dsaAllowed_(p.DSACode, u);
  const type = APP.PHOTO_TYPES.indexOf(p.Type) >= 0 ? p.Type : 'Other';
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(p.dataUrl || ''));
  if (!m) throw new Error('Please upload a JPG, PNG or WEBP image.');
  const bytes = Utilities.base64Decode(m[2]);
  if (bytes.length > APP.MAX_PHOTO_BYTES) throw new Error('Photo is too large (max 6 MB).');
  const ext = m[1].split('/')[1].replace('jpeg', 'jpg');
  const thumb = String(p.thumb || '');
  const okThumb = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(thumb) && thumb.length < 45000 ? thumb : '';
  return withLock_(function () {
    const id = nextId_('PHOTO', 'PH', 6);
    const name = d.DSACode + '_' + type.replace(/[^A-Za-z]+/g, '-') + '_' + id + '.' + ext;
    const folder = dsaFolder_(d.DSACode);
    const file = folder.createFile(Utilities.newBlob(bytes, m[1], name));
    let thumbId = '';
    if (okThumb) {
      const tb = Utilities.base64Decode(okThumb.split(',')[1]);
      thumbId = folder.createFile(Utilities.newBlob(tb, 'image/jpeg', 'thumb_' + name.replace(/\.\w+$/, '.jpg'))).getId();
      CacheService.getScriptCache().put('thumb_' + id, okThumb, APP.CACHE_SECONDS);
    }
    const rec = { PhotoID: id, DSACode: d.DSACode, Type: type, Caption: str_(p.Caption).slice(0, 200),
                  FileID: file.getId(), FileName: name, MimeType: m[1], UploadedBy: u.UserID,
                  UploadedByName: u.Name, UploadedAt: now_(), ThumbFileID: thumbId };
    append_('Photos', rec);
    audit_(u, 'Upload photo', 'DSA', d.DSACode, type + ' ' + id);
    return Object.assign({}, rec, { thumb: okThumb });
  });
}

function deletePhoto_(p, u) {
  return withLock_(function () {
    const ph = read_('Photos').filter(function (x) { return x.PhotoID === p.PhotoID; })[0];
    if (!ph) throw new Error('Photo not found.');
    dsaAllowed_(ph.DSACode, u);
    if (u.Role !== 'Admin' && ph.UploadedBy !== u.UserID) throw new Error('Only the uploader or an Admin can delete this photo.');
    try { DriveApp.getFileById(ph.FileID).setTrashed(true); } catch (e) { /* already gone */ }
    if (ph.ThumbFileID) { try { DriveApp.getFileById(ph.ThumbFileID).setTrashed(true); } catch (e) { /* gone */ } }
    sheet_('Photos').deleteRow(ph._row);
    bump_('Photos');
    audit_(u, 'Delete photo', 'DSA', ph.DSACode, ph.Type + ' ' + ph.PhotoID);
    return { ok: true };
  });
}

function photoRoot_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('PHOTO_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) { /* recreate below */ } }
  const f = DriveApp.createFolder('DSA Photos (' + settings_().COMPANY_NAME + ')');
  props.setProperty('PHOTO_FOLDER_ID', f.getId());
  return f;
}

function dsaFolder_(code) {
  const root = photoRoot_();
  const it = root.getFoldersByName(code);
  return it.hasNext() ? it.next() : root.createFolder(code);
}

/* ===================================================================
 *  Users & settings (Admin)
 * =================================================================== */

function saveUser_(p, u) {
  return withLock_(function () {
    const users = read_('Users');
    const existing = p.UserID ? users.filter(function (x) { return x.UserID === p.UserID; })[0] : null;
    if (p.UserID && !existing) throw new Error('User not found.');
    const rec = {
      Name: str_(p.Name), Username: str_(p.Username).toLowerCase(), Role: str_(p.Role),
      Mobile: digits_(p.Mobile), Email: str_(p.Email), Active: p.Active === false ? 'FALSE' : 'TRUE',
    };
    if (!rec.Name) throw new Error('Name is required.');
    if (!/^[a-z0-9._-]{3,30}$/.test(rec.Username)) throw new Error('Username: 3-30 letters/numbers, no spaces.');
    if (APP.ROLES.indexOf(rec.Role) < 0) throw new Error('Choose a role.');
    if (rec.Mobile && !isMobile_(rec.Mobile)) throw new Error('Mobile number is not valid.');
    const clash = users.filter(function (x) { return x.Username.toLowerCase() === rec.Username && (!existing || x.UserID !== existing.UserID); })[0];
    if (clash) throw new Error('Username already taken.');
    if (existing && existing.UserID === u.UserID && (rec.Active === 'FALSE' || rec.Role !== 'Admin')) {
      throw new Error('You cannot deactivate yourself or remove your own Admin role.');
    }
    if (existing && existing.Role === 'Employee' && rec.Role !== 'Employee') {
      const owns = read_('DSAs').some(function (d) { return d.EmployeeID === existing.UserID; });
      if (owns) throw new Error('This employee still has DSAs mapped. Reassign them first.');
    }
    let id;
    if (existing) {
      id = existing.UserID;
      write_('Users', existing._row, rec);
      if (existing.Name !== rec.Name) {
        read_('DSAs').forEach(function (d) { if (d.EmployeeID === id) write_('DSAs', d._row, { EmployeeName: rec.Name }); });
      }
      audit_(u, 'Update user', 'User', id, rec.Role + (rec.Active === 'FALSE' ? ' (inactive)' : ''));
    } else {
      checkPassword_(String(p.Password || ''));
      id = rec.Role === 'Employee' ? nextId_('EMP', 'EMP', 3) : nextId_('USR', 'USR', 3);
      const salt = Utilities.getUuid();
      Object.assign(rec, { UserID: id, Salt: salt, PasswordHash: hash_(String(p.Password), salt),
                           MustChangePassword: 'TRUE', CreatedAt: now_() });
      append_('Users', rec);
      audit_(u, 'Create user', 'User', id, rec.Role);
    }
    return publicUser_(read_('Users').filter(function (x) { return x.UserID === id; })[0]);
  });
}

function resetPassword_(p, u) {
  checkPassword_(String(p.Password || ''));
  return withLock_(function () {
    const t = read_('Users').filter(function (x) { return x.UserID === p.UserID; })[0];
    if (!t) throw new Error('User not found.');
    const salt = Utilities.getUuid();
    write_('Users', t._row, { Salt: salt, PasswordHash: hash_(String(p.Password), salt), MustChangePassword: 'TRUE' });
    CacheService.getScriptCache().remove('fail_' + String(t.Username).toLowerCase());
    audit_(u, 'Reset password', 'User', t.UserID, '');
    return { ok: true };
  });
}

function settings_() {
  const out = {};
  DEFAULT_SETTINGS.forEach(function (s) { out[s[0]] = s[1]; });
  read_('Settings').forEach(function (r) { if (r.Key) out[r.Key] = str_(r.Value); });
  return out;
}

function saveSettings_(p, u) {
  return withLock_(function () {
    const rows = read_('Settings');
    if (p.INCENTIVE_EMAIL !== undefined) {
      const bad = String(p.INCENTIVE_EMAIL).split(',').map(function (x) { return x.trim(); })
        .filter(function (x) { return !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x); });
      if (bad.length) throw new Error('Incentive email is not valid: ' + bad.join(', '));
    }
    ['DSA_RATE', 'EMP_RATE'].forEach(function (k) {
      if (p[k] !== undefined && !(Number(p[k]) >= 0)) throw new Error(k + ' must be a number.');
    });
    EDITABLE_SETTINGS.forEach(function (k) {
      if (p[k] === undefined) return;
      const row = rows.filter(function (r) { return r.Key === k; })[0];
      if (row) write_('Settings', row._row, { Value: str_(p[k]) });
      else append_('Settings', { Key: k, Value: str_(p[k]) });
    });
    audit_(u, 'Update settings', 'Settings', '', Object.keys(p).join(', '));
    return settings_();
  });
}

/* ===================================================================
 *  Weekly incentive – eligible = Connection Done AND Pending Payment = 0
 *  AND not already sent. Each lead goes out in exactly one batch.
 * =================================================================== */

function eligibility_(leads) {
  const sentIds = {};
  leads.forEach(function (l) { if (l.IncentiveStatus === 'Sent' && l.CustomerUserID) sentIds[normUserId_(l.CustomerUserID)] = l.LeadID; });
  const seen = {};
  const eligible = [];
  const duplicates = [];
  leads.forEach(function (l) {
    if (l.IncentiveStatus) return;                                   // already sent / already flagged
    if (l.Status !== 'Connection Done') return;
    if (l.PendingPayment === '' || l.PendingPayment === null || Number(l.PendingPayment) !== 0) return;
    if (!l.DSACode) return;
    const uid = normUserId_(l.CustomerUserID);
    if (!uid) return;                                                // User ID not entered yet
    if (sentIds[uid] || seen[uid]) { duplicates.push(l); return; }   // same subscriber already paid
    seen[uid] = true;
    eligible.push(l);
  });
  return { eligible: eligible, duplicates: duplicates };
}

function incentivePreview_() {
  const s = settings_();
  const r = eligibility_(read_('Leads'));
  return { eligible: r.eligible.map(clean_), duplicates: r.duplicates.map(clean_),
           dsaRate: Number(s.DSA_RATE), empRate: Number(s.EMP_RATE), emailTo: s.INCENTIVE_EMAIL };
}

/** Time-trigger entry point (every Monday ~10 AM IST). Also in the sheet menu. */
function runWeeklyIncentive() {
  MEMO_ = {};
  return processIncentives_({ UserID: 'SYSTEM', Name: 'Weekly trigger' });
}

function processIncentives_(by) {
  const s = settings_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let batchId = null;
  let flagged = 0;
  try {
    const leads = read_('Leads');
    const r = eligibility_(leads);
    r.duplicates.forEach(function (l) {
      write_('Leads', l._row, { IncentiveStatus: 'Not Eligible - Duplicate User ID' });
      flagged++;
    });
    if (r.eligible.length) {
      const dsaRate = Number(s.DSA_RATE) || 0;
      const empRate = Number(s.EMP_RATE) || 0;
      const existing = read_('IncentiveBatches').map(function (b) { return b.BatchID; });
      const base = 'INC-' + Utilities.formatDate(new Date(), APP.TZ, 'yyyyMMdd');
      batchId = base;
      for (let i = 2; existing.indexOf(batchId) >= 0; i++) batchId = base + '-' + i;
      const ts = now_();
      // Lock the leads into this batch FIRST, so a failed email can never cause a repeat.
      r.eligible.forEach(function (l) {
        write_('Leads', l._row, { IncentiveStatus: 'Sent', IncentiveBatchID: batchId, IncentiveSentAt: ts,
                                  DSAIncentive: dsaRate, EmpIncentive: empRate });
      });
      const n = r.eligible.length;
      append_('IncentiveBatches', {
        BatchID: batchId, CreatedAt: ts, CreatedBy: by.Name, LeadCount: n,
        DSAIncentiveTotal: n * dsaRate, EmpIncentiveTotal: n * empRate, GrandTotal: n * (dsaRate + empRate),
        EmailTo: s.INCENTIVE_EMAIL, EmailStatus: 'Pending',
        LeadIDs: r.eligible.map(function (l) { return l.LeadID; }).join(','),
      });
    }
  } finally {
    lock.releaseLock();
  }
  if (!batchId) {
    MailApp.sendEmail({
      to: s.INCENTIVE_EMAIL, cc: s.INCENTIVE_CC || undefined,
      subject: s.COMPANY_NAME + ' – DSA incentive: no new eligible connections this week',
      htmlBody: '<p>Hello,</p><p>There are no new leads with Status <b>Connection Done</b> and Pending Payment <b>0</b> since the last incentive email.</p>' +
                (flagged ? '<p>' + flagged + ' lead(s) were skipped because the same User ID was already incentivised.</p>' : '') +
                '<p>– DSA Management System</p>',
    });
    return { batchId: null, count: 0, duplicatesFlagged: flagged };
  }
  const res = sendBatchEmail_(batchId, by);
  res.duplicatesFlagged = flagged;
  return res;
}

/** Sends (or re-sends) the email for an existing batch. Never adds or changes leads. */
function sendBatchEmail_(batchId, by) {
  const s = settings_();
  const batch = read_('IncentiveBatches').filter(function (b) { return b.BatchID === batchId; })[0];
  if (!batch) throw new Error('Batch not found.');
  const leads = read_('Leads').filter(function (l) { return l.IncentiveBatchID === batchId; });
  const dsas = {};
  read_('DSAs').forEach(function (d) { dsas[d.DSACode] = d; });

  const byDsa = {};
  const byEmp = {};
  leads.forEach(function (l) {
    (byDsa[l.DSACode] = byDsa[l.DSACode] || { n: 0, amt: 0, emp: l.EmployeeName }).n++;
    byDsa[l.DSACode].amt += Number(l.DSAIncentive) || 0;
    (byEmp[l.EmployeeID] = byEmp[l.EmployeeID] || { n: 0, amt: 0, name: l.EmployeeName }).n++;
    byEmp[l.EmployeeID].amt += Number(l.EmpIncentive) || 0;
  });
  const dsaTotal = leads.reduce(function (a, l) { return a + (Number(l.DSAIncentive) || 0); }, 0);
  const empTotal = leads.reduce(function (a, l) { return a + (Number(l.EmpIncentive) || 0); }, 0);

  const th = 'style="background:#0f2a47;color:#fff;padding:6px 8px;text-align:left;font-size:12px"';
  const td = 'style="border-bottom:1px solid #e3e8ef;padding:6px 8px;font-size:12px"';
  const tdr = 'style="border-bottom:1px solid #e3e8ef;padding:6px 8px;font-size:12px;text-align:right"';
  function table(head, rows) {
    return '<table cellspacing="0" style="border-collapse:collapse;margin:8px 0 20px;font-family:Arial,sans-serif">' +
      '<tr>' + head.map(function (h) { return '<th ' + th + '>' + esc_(h) + '</th>'; }).join('') + '</tr>' +
      rows.map(function (r) { return '<tr>' + r.map(function (c) { return typeof c === 'number' ? '<td ' + tdr + '>' + inr_(c) + '</td>' : '<td ' + td + '>' + esc_(c) + '</td>'; }).join('') + '</tr>'; }).join('') +
      '</table>';
  }
  const dsaRows = Object.keys(byDsa).sort().map(function (code) {
    const d = dsas[code] || {};
    return [code, d.Name || '', d.ShopName || '', d.Mobile || '', byDsa[code].emp || '', d.AccountHolder || '',
            d.AccountNumber || '', d.IFSC || '', d.UPI || '', String(byDsa[code].n), byDsa[code].amt];
  });
  const empRows = Object.keys(byEmp).sort().map(function (id) {
    return [id, byEmp[id].name || '', String(byEmp[id].n), byEmp[id].amt];
  });
  const leadRows = leads.map(function (l) {
    return [l.LeadID, l.CustomerUserID, l.ConnectionDate, l.CustomerName, l.Mobile, l.Area, l.PlanName, Number(l.PlanAmount) || 0,
            Number(l.TotalPaid) || 0, l.PaymentMode, l.DSACode + ' ' + l.DSAShop, l.EmployeeName];
  });

  const html = '<div style="font-family:Arial,sans-serif;color:#1d2733">' +
    '<h2 style="margin:0 0 4px">DSA incentive – ' + esc_(batchId) + '</h2>' +
    '<p style="margin:0 0 16px;color:#5b6675">' + leads.length + ' new connection(s) with Status "Connection Done" and Pending Payment 0. ' +
    'These leads are now marked <b>Sent</b> and will not appear in any future email.</p>' +
    '<table cellspacing="0" style="margin-bottom:20px"><tr>' +
      '<td style="padding:10px 16px;background:#eef4fb"><div style="font-size:11px;color:#5b6675">DSA incentive</div><div style="font-size:20px;font-weight:bold">' + inr_(dsaTotal) + '</div></td>' +
      '<td style="padding:10px 16px;background:#eef4fb"><div style="font-size:11px;color:#5b6675">Employee incentive</div><div style="font-size:20px;font-weight:bold">' + inr_(empTotal) + '</div></td>' +
      '<td style="padding:10px 16px;background:#0f2a47;color:#fff"><div style="font-size:11px">Total payable</div><div style="font-size:20px;font-weight:bold">' + inr_(dsaTotal + empTotal) + '</div></td>' +
    '</tr></table>' +
    '<h3>Pay to DSAs</h3>' + table(['DSA code', 'Name', 'Shop', 'Mobile', 'Employee', 'A/c holder', 'A/c no.', 'IFSC', 'UPI', 'Connections', 'Amount'], dsaRows) +
    '<h3>Pay to employees</h3>' + table(['Emp ID', 'Name', 'Connections', 'Amount'], empRows) +
    '<h3>Lead details</h3>' + table(['Lead ID', 'User ID', 'Connected on', 'Customer', 'Mobile', 'Area', 'Plan', 'Plan amt', 'Paid', 'Mode', 'DSA', 'Employee'], leadRows) +
    '<p style="color:#8a94a3;font-size:11px">Generated ' + esc_(now_()) + ' IST by the DSA Management System. A CSV of the lead details is attached.</p></div>';

  const csvHead = ['LeadID', 'CustomerUserID', 'ConnectionDate', 'CustomerName', 'Mobile', 'Area', 'City', 'Pincode', 'PlanName', 'PlanAmount',
                   'TotalPaid', 'PaymentMode', 'PendingPayment', 'DSACode', 'DSAName', 'DSAShop', 'DSAAccountHolder',
                   'DSAAccountNumber', 'DSAIFSC', 'DSAUPI', 'EmployeeID', 'EmployeeName', 'DSAIncentive', 'EmpIncentive', 'BatchID'];
  const csv = [csvHead.join(',')].concat(leads.map(function (l) {
    const d = dsas[l.DSACode] || {};
    return [l.LeadID, l.CustomerUserID, l.ConnectionDate, l.CustomerName, l.Mobile, l.Area, l.City, l.Pincode, l.PlanName, l.PlanAmount,
            l.TotalPaid, l.PaymentMode, l.PendingPayment, l.DSACode, l.DSAName, l.DSAShop, d.AccountHolder,
            d.AccountNumber, d.IFSC, d.UPI, l.EmployeeID, l.EmployeeName, l.DSAIncentive, l.EmpIncentive, batchId]
      .map(csvCell_).join(',');
  })).join('\r\n');

  const subject = s.COMPANY_NAME + ' – DSA incentive ' + batchId + ' – ' + leads.length + ' connection(s) – ' + inr_(dsaTotal + empTotal);
  const res = { batchId: batchId, count: leads.length, dsaTotal: dsaTotal, empTotal: empTotal };
  try {
    MailApp.sendEmail({ to: s.INCENTIVE_EMAIL, cc: s.INCENTIVE_CC || undefined, subject: subject, htmlBody: html,
                        attachments: [Utilities.newBlob('\ufeff' + csv, 'text/csv', batchId + '.csv')] });
    withLock_(function () { write_('IncentiveBatches', batch._row, { EmailStatus: 'Sent', EmailedAt: now_(), EmailTo: s.INCENTIVE_EMAIL }); });
    audit_(by, 'Incentive email sent', 'Batch', batchId, leads.length + ' leads to ' + s.INCENTIVE_EMAIL);
    res.emailStatus = 'Sent';
  } catch (err) {
    withLock_(function () { write_('IncentiveBatches', batch._row, { EmailStatus: 'Failed: ' + String(err.message || err).slice(0, 200) }); });
    audit_(by, 'Incentive email FAILED', 'Batch', batchId, String(err.message || err));
    res.emailStatus = 'Failed';
    res.error = String(err.message || err);
  }
  return res;
}

/* ===================================================================
 *  Setup, trigger & sheet menu
 * =================================================================== */

/** Run once from the Apps Script editor. Safe to run again (it never deletes data). */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const props = PropertiesService.getScriptProperties();
  props.setProperty('SHEET_ID', ss.getId());
  secret_();
  Object.keys(SCHEMA).forEach(function (name) {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    const headers = SCHEMA[name];
    const have = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0] : [];
    headers.forEach(function (h) {
      if (have.indexOf(h) < 0) { have.push(h); sh.getRange(1, have.length).setValue(h); }
    });
    sh.getRange(1, 1, 1, have.length).setFontWeight('bold').setBackground('#0f2a47').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  });
  bumpAll_();
  const blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);

  const existingKeys = read_('Settings').map(function (r) { return r.Key; });
  DEFAULT_SETTINGS.forEach(function (s) {
    if (existingKeys.indexOf(s[0]) < 0) append_('Settings', { Key: s[0], Value: s[1], Description: s[2] });
  });
  if (!read_('Users').length) {
    const salt = Utilities.getUuid();
    append_('Users', { UserID: 'USR001', Username: 'admin', Name: 'Administrator', Role: 'Admin', Active: 'TRUE',
                       MustChangePassword: 'TRUE', Salt: salt, PasswordHash: hash_('Admin@12345', salt), CreatedAt: now_() });
    props.setProperty('SEQ_USR', '1');
    Logger.log('Created login → username: admin   password: Admin@12345   (you must change it at first login)');
  }
  bumpAll_();
  photoRoot_();
  installWeeklyTrigger();
  Logger.log('Setup complete. Now: Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone).');
}

function installWeeklyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runWeeklyIncentive') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runWeeklyIncentive').timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY)
    .atHour(10).nearMinute(0).inTimezone(APP.TZ).create();
  // Clears the speed cache whenever someone edits the Google Sheet by hand.
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'onSheetChange') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('onSheetChange').forSpreadsheet(ss_()).onChange().create();
  Logger.log('Weekly incentive email scheduled: every Monday 10–11 AM IST.');
}

function onSheetChange() { bumpAll_(); }

/** Simple trigger: also runs on manual edits. */
function onEdit(e) {
  try { const n = e.range.getSheet().getName(); if (SCHEMA[n]) bump_(n); } catch (err) { bumpAll_(); }
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('DSA Admin')
    .addItem('Send incentive email now', 'menuRunIncentive_')
    .addItem('Re-install Monday trigger', 'installWeeklyTrigger')
    .addItem('Run setup (safe to repeat)', 'setup')
    .addToUi();
}

function menuRunIncentive_() {
  const ui = SpreadsheetApp.getUi();
  const n = eligibility_(read_('Leads')).eligible.length;
  if (ui.alert('Send incentive email now?', n + ' eligible lead(s) will be emailed to ' + settings_().INCENTIVE_EMAIL +
               ' and locked as Sent.', ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  const r = processIncentives_({ UserID: 'SHEET', Name: Session.getActiveUser().getEmail() || 'Sheet menu' });
  ui.alert(r.batchId ? 'Batch ' + r.batchId + ': ' + r.count + ' lead(s), email ' + r.emailStatus : 'No eligible leads – a short note was emailed.');
}

/* ===================================================================
 *  Sheet helpers
 * =================================================================== */

let SS_ = null;
let MEMO_ = {};   // per-request memory of tables already read

function ss_() {
  if (SS_) return SS_;
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  SS_ = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  return SS_;
}

function sheet_(name) {
  const sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('Sheet "' + name + '" is missing. Run setup() in Apps Script.');
  return sh;
}

/* ---- Speed: tables are cached in CacheService (shared by all users) and in memory per request.
 *      Every write through this script bumps the table's version, so the cache is never stale.
 *      Direct edits in the Google Sheet bump it too (onSheetChange trigger). ---- */
const CHUNK_ = 25000;   // chars per cache entry (CacheService limit is 100 KB per value)

function tableVersion_(name) {
  const c = CacheService.getScriptCache();
  let v = c.get('ver_' + name);
  if (!v) { v = String(Date.now()); c.put('ver_' + name, v, APP.CACHE_SECONDS); }
  return v;
}

function bump_(name) {
  delete MEMO_[name];
  try { CacheService.getScriptCache().put('ver_' + name, Date.now() + '-' + Math.random().toString(36).slice(2, 8), APP.CACHE_SECONDS); } catch (e) { /* ignore */ }
}

function bumpAll_() { Object.keys(SCHEMA).forEach(bump_); }

function cacheGet_(key) {
  const c = CacheService.getScriptCache();
  const n = Number(c.get(key) || 0);
  if (!n) return null;
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(key + '_' + i);
  const parts = c.getAll(keys);
  let json = '';
  for (let i = 0; i < n; i++) { if (parts[keys[i]] == null) return null; json += parts[keys[i]]; }
  try { return JSON.parse(json); } catch (e) { return null; }
}

function cachePut_(key, rows) {
  try {
    const json = JSON.stringify(rows);
    if (json.length > 8000000) return;          // very large table – read from the sheet
    const map = {};
    let n = 0;
    for (let i = 0; i < json.length; i += CHUNK_) map[key + '_' + n++] = json.slice(i, i + CHUNK_);
    const c = CacheService.getScriptCache();
    c.putAll(map, APP.CACHE_SECONDS);
    c.put(key, String(n), APP.CACHE_SECONDS);   // written last = marks the entry complete
  } catch (e) { /* cache full or unavailable – fine, we just read the sheet next time */ }
}

function read_(name) {
  if (!MEMO_[name]) {
    const key = 'tbl_' + name + '_' + tableVersion_(name);
    MEMO_[name] = cacheGet_(key);
    if (!MEMO_[name]) { MEMO_[name] = readSheet_(name); cachePut_(key, MEMO_[name]); }
  }
  return MEMO_[name].map(function (o) { return Object.assign({}, o); });
}

function readSheet_(name) {
  const values = sheet_(name).getDataRange().getValues();
  const headers = values[0] || [];
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (row.every(function (c) { return c === '' || c === null; })) continue;
    const o = { _row: i + 1 };
    headers.forEach(function (h, j) {
      if (!h) return;
      const v = norm_(row[j]);
      // Text columns typed directly into the sheet may come back as numbers/booleans – keep them as text.
      const isNum = (NUMERIC[name] || []).indexOf(h) >= 0;
      if (typeof v === 'boolean') o[h] = v ? 'TRUE' : 'FALSE';
      else if (typeof v === 'number' && !isNum) o[h] = String(v);
      else o[h] = v;
    });
    out.push(o);
  }
  return out;
}

function headers_(sh) {
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
}

function toCell_(name, key, v) {
  if ((NUMERIC[name] || []).indexOf(key) >= 0) return v === '' || v === null || v === undefined ? '' : Number(v);
  if (v === null || v === undefined) return '';
  const s = String(v);
  // Keep text as text (leading zeros, long account numbers, dates) and block formula injection.
  return /^[=+\-@0-9.]/.test(s) ? "'" + s : s;
}

function append_(name, obj) {
  const sh = sheet_(name);
  const h = headers_(sh);
  sh.appendRow(h.map(function (k) { return obj[k] === undefined ? '' : toCell_(name, k, obj[k]); }));
  bump_(name);
}

function write_(name, rowIndex, obj) {
  const sh = sheet_(name);
  const h = headers_(sh);
  const range = sh.getRange(rowIndex, 1, 1, h.length);
  const row = range.getValues()[0].map(function (v, j) { return toCell_(name, h[j], norm_(v)); });
  Object.keys(obj).forEach(function (k) {
    const j = h.indexOf(k);
    if (j >= 0) row[j] = toCell_(name, k, obj[k]);
  });
  range.setValues([row]);
  bump_(name);
}

function norm_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, APP.TZ, 'yyyy-MM-dd HH:mm:ss').replace(' 00:00:00', '');
  return v === null || v === undefined ? '' : v;
}

function clean_(o) {
  const c = {};
  Object.keys(o).forEach(function (k) { if (k !== '_row') c[k] = o[k]; });
  return c;
}

function nextId_(key, prefix, width) {
  const props = PropertiesService.getScriptProperties();
  const n = Number(props.getProperty('SEQ_' + key) || 0) + 1;
  props.setProperty('SEQ_' + key, String(n));
  return prefix + String(n).padStart(width, '0');
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function audit_(u, action, entity, id, details) {
  try {
    append_('AuditLog', { Time: now_(), UserID: u.UserID, UserName: u.Name, Action: action, Entity: entity,
                          EntityID: id, Details: details });
  } catch (e) { /* never block the main action on audit */ }
}

/* ===================================================================
 *  Small utilities
 * =================================================================== */

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function now_() { return Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd HH:mm:ss'); }
function today_() { return Utilities.formatDate(new Date(), APP.TZ, 'yyyy-MM-dd'); }
function str_(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function digits_(v) { const d = str_(v).replace(/\D/g, ''); return d.length === 12 && d.indexOf('91') === 0 ? d.slice(2) : d; }
function isMobile_(m) { return /^[6-9]\d{9}$/.test(String(m || '')); }
function truthy_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
function inr_(n) { return 'Rs ' + Number(n || 0).toLocaleString('en-IN'); }
function esc_(s) {
  return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function csvCell_(v) {
  let s = v === undefined || v === null ? '' : String(v);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/**
 * Lead capture for the marketing site (pay.funti3r.xyz).
 *
 * Bound to the "Funti3r Pay Waitlist" Google Sheet and deployed as a web app
 * (Execute as: Me, Who has access: Anyone). The site POSTs JSON as text/plain;
 * this script validates it, appends a row, and emails each demo/sales enquiry.
 * The sheet itself needs no sharing.
 *
 * Responses: {"result":"ok"} | {"result":"duplicate"} | {"result":"error"}
 */

const NOTIFY_TO = 'info@funti3r.xyz';

const TABS = {
  waitlist: { name: 'Waitlist', headers: ['Timestamp', 'Email'] },
  enquiries: {
    name: 'Enquiries',
    headers: ['Timestamp', 'Type', 'Email', 'Name', 'Company', 'Message', 'Website', 'Country', 'Team size'],
  },
};

const TYPES = ['demo', 'sales', 'waitlist'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_LEN = { message: 2000, default: 200 };

function doPost(e) {
  let lead;
  try {
    lead = clean(JSON.parse(e.postData.contents));
  } catch (err) {
    return reply('error');
  }
  if (!lead) return reply('error');

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (err) {
    return reply('error');
  }
  try {
    if (lead.type === 'waitlist') {
      const sheet = tab(TABS.waitlist);
      const emails = sheet.getLastRow() > 1
        ? sheet.getRange(2, 2, sheet.getLastRow() - 1, 1).getValues()
        : [];
      const wanted = lead.email.toLowerCase();
      if (emails.some(function (row) { return String(row[0]).toLowerCase() === wanted; })) {
        return reply('duplicate');
      }
      sheet.appendRow([new Date(), safe(lead.email)]);
      return reply('ok');
    }

    tab(TABS.enquiries).appendRow([
      new Date(), lead.type, lead.email, lead.name, lead.company, lead.message,
      lead.website, lead.country, lead.team_size,
    ].map(safe));
  } finally {
    lock.releaseLock();
  }

  // The row is saved; a mail failure must not fail the submission.
  try {
    notify(lead);
  } catch (err) {
    console.error('Enquiry email failed: ' + err);
  }
  return reply('ok');
}

/** Returns a validated lead with only known fields, or null. */
function clean(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const field = function (key) {
    const max = MAX_LEN[key] || MAX_LEN.default;
    return typeof raw[key] === 'string' ? raw[key].trim().slice(0, max) : '';
  };
  const lead = {
    type: field('type'),
    email: field('email').toLowerCase(),
    name: field('name'),
    company: field('company'),
    message: field('message'),
    website: field('website'),
    country: field('country'),
    team_size: field('team_size'),
  };
  if (TYPES.indexOf(lead.type) === -1 || !EMAIL_RE.test(lead.email)) return null;
  return lead;
}

/** Stops a value like "=IMPORTXML(...)" from running as a formula in the sheet. */
function safe(value) {
  return typeof value === 'string' && /^[=+\-@]/.test(value) ? "'" + value : value;
}

function tab(spec) {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = book.getSheetByName(spec.name);
  if (!sheet) {
    sheet = book.insertSheet(spec.name);
    sheet.appendRow(spec.headers);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function notify(lead) {
  const label = lead.type === 'demo' ? 'Demo request' : 'Sales enquiry';
  const lines = [
    'Name: ' + lead.name,
    'Email: ' + lead.email,
    'Company: ' + lead.company,
    'Website: ' + lead.website,
    'Country: ' + lead.country,
    'Team size: ' + lead.team_size,
    '',
    lead.message,
  ];
  MailApp.sendEmail({
    to: NOTIFY_TO,
    replyTo: lead.email,
    subject: label + ' from ' + (lead.company || lead.name || lead.email),
    body: lines.join('\n'),
  });
}

function reply(result) {
  return ContentService.createTextOutput(JSON.stringify({ result: result }))
    .setMimeType(ContentService.MimeType.JSON);
}

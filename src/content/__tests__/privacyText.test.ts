import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_IDP_ORIGIN, PREVIOUS_IDP_ORIGIN } from '../../auth/config';
import { REPORT_TEXT } from '../../report/consentState';
import { CONTACT_ADDRESS, PRIVACY, parsePrivacy, splitContact } from '../privacyText';

const FILE = readFileSync(path.resolve(__dirname, '../privacy.md'), 'utf8');

describe('parsePrivacy', () => {
  it('reads a title, the blocks before the first heading, and each section with its paragraphs and lists', () => {
    const doc = parsePrivacy('# Title\n\nFirst.\n\n## One\n\nA paragraph.\n\n- a\n- b\n\nAfter the list.\n\n## Two\n\n- only\n');
    expect(doc).toEqual({
      title: 'Title',
      intro: [{ kind: 'p', text: 'First.' }],
      sections: [
        {
          heading: 'One',
          blocks: [
            { kind: 'p', text: 'A paragraph.' },
            { kind: 'ul', items: ['a', 'b'] },
            { kind: 'p', text: 'After the list.' },
          ],
        },
        { heading: 'Two', blocks: [{ kind: 'ul', items: ['only'] }] },
      ],
    });
  });

  it('starts a new list after a paragraph or a blank line, and takes Windows line ends', () => {
    const doc = parsePrivacy('# T\r\n\r\n## S\r\n\r\n- a\r\n\r\n- b\r\ntext\r\n- c\r\n');
    expect(doc.sections[0]!.blocks).toEqual([
      { kind: 'ul', items: ['a'] },
      { kind: 'ul', items: ['b'] },
      { kind: 'p', text: 'text' },
      { kind: 'ul', items: ['c'] },
    ]);
  });

  it('refuses a text with no title on its first line', () => {
    expect(() => parsePrivacy('Privacy\n\n## One\n')).toThrow(/first line/);
    expect(() => parsePrivacy('')).toThrow(/first line/);
  });

  it('refuses markup it would show as typed: a second title, a deeper heading, an empty heading or list item', () => {
    expect(() => parsePrivacy('# T\n\n# Again\n')).toThrow(/line 3/);
    expect(() => parsePrivacy('# T\n\n### Deep\n')).toThrow(/line 3/);
    expect(() => parsePrivacy('# T\n\n## \n')).toThrow(/line 3/);
    expect(() => parsePrivacy('# T\n\n- \n')).toThrow(/line 3/);
    expect(() => parsePrivacy('# \n')).toThrow(/first line/);
  });
});

describe('splitContact', () => {
  it('cuts a text at each contact address and keeps everything else as it is', () => {
    expect(splitContact(`Write to ${CONTACT_ADDRESS}.`)).toEqual(['Write to ', { address: CONTACT_ADDRESS }, '.']);
    expect(splitContact(`${CONTACT_ADDRESS} or ${CONTACT_ADDRESS}`)).toEqual([
      { address: CONTACT_ADDRESS },
      ' or ',
      { address: CONTACT_ADDRESS },
    ]);
    expect(splitContact('No address here.')).toEqual(['No address here.']);
  });
});

describe('the privacy text (src/content/privacy.md)', () => {
  it('is what the page shows: the parsed file', () => {
    expect(PRIVACY).toEqual(parsePrivacy(FILE));
    expect(PRIVACY.title).toBe('Privacy');
  });

  it('covers every subject the page owes its reader, in order', () => {
    expect(PRIVACY.sections.map((s) => s.heading)).toEqual([
      'Who runs this',
      'The short version',
      'Your account',
      'What stays on your device',
      'Your collection',
      'Pictures',
      'Server logs',
      'Diagnostic ids',
      'Error reports',
      'Where it is kept',
      'What we never do',
      'Getting an account',
      'A copy of your data, or deleting it',
      'Contact',
    ]);
    for (const section of PRIVACY.sections) expect(section.blocks.length, section.heading).toBeGreaterThan(0);
  });

  it('carries the date of this version before the first section', () => {
    expect(PRIVACY.intro).toEqual([{ kind: 'p', text: expect.stringMatching(/^Version of \d{1,2} [A-Z][a-z]+ 20\d\d\.$/) }]);
  });

  it('names the contact address where it tells the reader to write, and no other address', () => {
    const withAddress = PRIVACY.sections.filter((s) => JSON.stringify(s.blocks).includes(CONTACT_ADDRESS)).map((s) => s.heading);
    expect(withAddress).toEqual(['A copy of your data, or deleting it', 'Contact']);
    expect(FILE.match(/[\w.+-]+@[\w.-]+\.\w+/g)).toEqual([CONTACT_ADDRESS, CONTACT_ADDRESS, CONTACT_ADDRESS]);
  });

  // LG-M1: the diagnostic ids, in the words Ross approved on 11-14 (LGMOB desk item), the regional default, and
  // the Art. 21(4) objection line.
  it('carries the approved diagnostic ids paragraph verbatim, then the regional default', () => {
    expect(PRIVACY.sections.find((s) => s.heading === 'Diagnostic ids')!.blocks).toEqual([
      {
        kind: 'p',
        text: 'The app adds a random id to its requests to our own servers and to each change you make, so we can trace a problem. A new id is made for each sync, each online search or lookup, and each action (changes you make together share one). The id is made from nothing about your phone or your account, but our servers log it next to the request it arrived with, which they already link to your account. We use it only to find and fix faults, never for analytics or advertising. The id for a change stays on your phone with that change only until that change has synced. It is seen only by our services and, in transit, by our network provider (Cloudflare). You can turn it off in Settings, under Privacy, on each device; that stops new ids and removes them from every change on that device not yet sent, but not the normal log our servers keep of every request, which includes your account and IP address.',
      },
      {
        kind: 'p',
        text: 'If your device is set to a time zone in the EU, Norway, Iceland or Liechtenstein, or to one that names no place, the ids start off, and the app asks whether you want them on.',
      },
    ]);
  });

  it('tells the reader they can object to a use based on legitimate interests, at the contact address', () => {
    expect(JSON.parse(section('Contact'))).toContainEqual({
      kind: 'p',
      text: `You can object to any use of your data based on our legitimate interests by writing to ${CONTACT_ADDRESS}.`,
    });
  });

  it('says the central log copy exists now, for 14 days or less when it fills, not that it is being added', () => {
    const logs = section('Server logs');
    expect(logs).not.toMatch(/We are adding|will be kept/);
    expect(logs).toMatch(/central copy of these logs/);
    expect(logs).toMatch(/kept for 14 days, or less if it reaches its size limit/);
  });

  it('is the version of 22 December 2026', () => {
    expect(PRIVACY.intro).toEqual([{ kind: 'p', text: 'Version of 22 December 2026.' }]);
  });

  it('names the host people sign in on', () => {
    expect(section('Your account')).toContain(`our own sign-in server, ${new URL(DEFAULT_IDP_ORIGIN).host}.`);
    expect(FILE).not.toContain(new URL(PREVIOUS_IDP_ORIGIN).host);
  });

  it('says the copy on the device holds each figure\'s lowest store price (HL-APP)', () => {
    expect(section('What stays on your device')).toMatch(/a copy of your collection, with the catalogue's facts and lowest store price for each figure,/);
  });

  // LGMOB-2 U3b (U8t): the error-report paragraph extends the Q1 a wording (12-14) with the fields actually sent; Q2 a:
  // the report is never called anonymous. Neither the paragraph nor the sheet and switch words promise a 14-day keep
  // or "no account details" (the report is sent while signed in).
  // CHAL1 S4: the list names every field a report carries (report.proto ClientReport: report_id, kind/error_class/
  // connect_code, http_status, route, frames, build_id, online, device, minute, repeats, traces), in plain words.
  it('carries the error-report paragraph verbatim (Q1 a plus the fields sent), naming every field a report carries', () => {
    expect(PRIVACY.sections.find((s) => s.heading === 'Error reports')!.blocks).toEqual([
      {
        kind: 'p',
        text: "If the app hits an error, it can send us a short report: its report number, which screen, the error type and code, the server's reply code, where in the app's code it happened, the app version, the kind of device, whether it was online, the time to the minute, how often it repeated, and the diagnostic ids above if they are on. It has nothing you typed. It is sent while you are signed in, so our servers log it like any other request. You choose each time, or turn on Always send in Settings. A report not sent within 14 days is deleted from your phone; a sent one is kept like the server logs above.",
      },
    ]);
  });

  // CHAL1 S3: the sheet words Ross approved on 12-14 (Q1 a, as drafted; PLAN.md section 7), word for word
  it('carries the approved sheet words verbatim: the ask, the Always send note and the link', () => {
    expect(REPORT_TEXT.ask).toBe('Something went wrong. Send us a report? It has nothing you typed.');
    expect(REPORT_TEXT.always).toBe('Always send (you can turn this off any time in your profile)');
    expect(REPORT_TEXT.see).toBe('See what is sent');
  });

  it('never calls a report anonymous, nor promises a 14-day keep or no account details, in the page or the app words', () => {
    expect(FILE).not.toMatch(/anonym/i);
    const words = [section('Error reports'), JSON.stringify(Object.values(REPORT_TEXT).map((t) => (typeof t === 'function' ? t('R') : t)))];
    for (const text of words) {
      expect(text).not.toMatch(/anonym/i);
      expect(text).not.toMatch(/kept for 14 days/i);
      expect(text).not.toMatch(/no account details/i);
    }
  });

  // Challenge round 1: sentences that were false or said less than is recorded. Each is pinned by what it must
  // and must not say; the proof that each is true is FACTS.md, not this test.
  const section = (heading: string) => JSON.stringify(PRIVACY.sections.find((s) => s.heading === heading)!.blocks);

  it('says a signed-in search is sent to the server', () => {
    const device = section('What stays on your device');
    expect(device).toMatch(/signed in, what you type in Search is also sent to our server to search the catalogue/);
    expect(device).toMatch(/barcode/);
  });

  it('says the settings and recent searches follow the account (SC-MOBILE-PREFS), and calls none of them never sent', () => {
    const device = section('What stays on your device');
    expect(device).toMatch(/When you are signed in, those settings and your recent searches are saved to your account/);
    expect(FILE).not.toMatch(/never sent/);
    expect(FILE).not.toMatch(/recent searches stays on the device/);
    expect(section('Your collection')).toMatch(/your settings and recent searches/);
  });

  it('says what protects the data on the device and what does not', () => {
    const device = section('What stays on your device');
    expect(device).toMatch(/The app does not encrypt what it keeps there/);
    expect(device).toMatch(/Other websites cannot read it/);
    expect(FILE).not.toMatch(/cannot be copied off the device/);
    expect(device).toMatch(/Signing out removes your sign-in tokens, pictures and recent searches/);
    expect(device).toMatch(/The copy of your collection, any unsent edits and that key stay/);
  });

  it('tells the reader how to clear the device, and does not promise that removing the app clears it', () => {
    const device = section('What stays on your device');
    expect(device).toMatch(/clear this site's data in your browser's site settings/);
    expect(FILE).not.toMatch(/or removing the app, deletes/);
    expect(device).toMatch(/Removing the app or its icon may leave/);
  });

  it('the short version agrees with the body: no other account can read a collection, the person running the servers can', () => {
    const short = section('The short version');
    expect(FILE).not.toMatch(/Only your account can read/);
    expect(short).toMatch(/No other account can read your collection/);
    expect(short).toMatch(/person who runs the servers/);
    expect(section('Your collection')).toMatch(/whoever runs it can technically read it/);
  });

  it('lists what the web server logs and what the sign-in server records', () => {
    const logs = section('Server logs');
    for (const field of [/the time/, /the address asked for/, /the result/, /referrer/, /user agent/, /IP address/]) expect(logs).toMatch(field);
    const account = section('Your account');
    for (const field of [/sign-in name/, /email address/, /IP address/, /city/, /browser and device/]) expect(account).toMatch(field);
  });

  it('gives no backup period it cannot keep: none of the old three-month claims, and the collection copies have no limit yet', () => {
    expect(FILE).not.toMatch(/kept for three months|after three months/);
    const kept = section('Where it is kept');
    expect(kept).toMatch(/sign-in database/);
    expect(kept).toMatch(/30 days/);
    expect(kept).toMatch(/collection database/);
    expect(kept).toMatch(/until we delete them by hand/);
    expect(kept).toMatch(/We are setting a limit/);
  });

  // Challenge round 2: the sign-in copies made before the 5 November 2026 move to the new store have no expiry rule.
  it('says only the sign-in backups made since the move expire, and that the older sign-in copies stay until deleted by hand', () => {
    const kept = section('Where it is kept');
    expect(kept).not.toMatch(/Backups of the sign-in database reach back/);
    expect(kept).toMatch(/sign-in database made since the move to a new backup store on 5 November 2026 reach back three months, and a backup older than that is removed 30 days later/);
    expect(kept).toMatch(/Copies made before that move are kept until we delete them by hand/);
  });

  it('does not mention the Sync switches or the Delete Account button', () => {
    expect(FILE).not.toMatch(/Delete Account|Sync (switch|Owned|Ordered|Wished)/i);
    expect(section('A copy of your data, or deleting it')).toMatch(/privacy@figurecollecting\.com/);
  });

  it('describes getting an account as the invitation flow runs: one-time link, the four fields, second step, email confirmation', () => {
    const account = section('Getting an account');
    for (const part of [/by invitation/, /works once/, /sign-in name, your name, your email address and a password/, /second sign-in step/, /follow the link in the email/]) {
      expect(account).toMatch(part);
    }
    expect(FILE).not.toMatch(/When invitations start/);
  });

  it('has no note that one language is the official one, and no markup left for the reader to see', () => {
    expect(FILE).not.toMatch(/official (version|language|wording)|English (version|wording|text)/i);
    const shown = [PRIVACY.title, ...PRIVACY.intro, ...PRIVACY.sections.flatMap((s) => [s.heading, ...s.blocks])]
      .flatMap((b) => (typeof b === 'string' ? [b] : b.kind === 'p' ? [b.text] : b.items));
    for (const text of shown) expect(text).not.toMatch(/[*_`#\[\]<>]|^\s|\s$|^- /);
  });
});

// Scratch: prints current behavior for failing expectations. Deleted after triage.
const a = require('./extension/shared/apply-answers.js');
global.__qtsSemanticFields = require('./extension/shared/semantic-fields.js');
const CAND = { firstName: 'Alex', lastName: 'Tester', country: 'Poland', city: 'Warsaw', nationality: 'Polish', languages: '' };
const context = { normalApply: true, experiences: [{ companyName: 'Initech', isCurrent: true }], jobCompany: 'Exadel', jobLocation: 'Warsaw, Poland' };
const eur = (label, extra = {}, who = CAND, ctx = context) => a.resolveFields([{ id: 'f', label, kind: 'select', options: ['Yes', 'No'], required: true }], who, [], { ...ctx, ...extra }).answers.f?.value;
const fill = (label, extra = {}, rows = []) => a.resolveField({ id: 'f', kind: 'checkbox', label, ...extra }, {}, rows, { normalApply: true });

console.log('--- EU work rights (#203) ---');
console.log('Germany:', JSON.stringify(eur('Are you authorized to work in Germany?')));
console.log('EU:', JSON.stringify(eur('Are you eligible to work in the EU?')));
console.log('UK:', JSON.stringify(eur('Do you have the right to work in the United Kingdom?')));
console.log('posted remote:', JSON.stringify(eur('Are you legally authorized to work in the country this position is posted?', { jobLocation: 'Remote' })));
console.log('combined sponsorship:', JSON.stringify(eur('Are you authorized to work in Germany or will you require sponsorship?')));
console.log('without sponsorship:', JSON.stringify(eur('Are you authorized to work in Germany without sponsorship?')));
console.log('Indian national Germany:', JSON.stringify(eur('Are you authorized to work in Germany?', {}, { ...CAND, nationality: 'Indian' })));

console.log('--- opt-ins (#189 #192 #301 #303 #307) ---');
for (const label of [
  'WorkWave has my consent to contact me about future job opportunities.',
  'Arden University can use my phone number for recruiting-related communication via SMS.',
  'I consent to being kept in the talent pool for future opportunities under the privacy policy',
  'Yes, XTB can contact me about future job opportunities for up to 1 year, in line with the privacy notice',
  'I agree to receive marketing emails',
]) console.log(label.slice(0, 40) + '...', JSON.stringify(fill(label, { required: false })));
const savedYes = [{ id: 's', scope: 'manager', questionText: 'Consent to future recruitment', questionKey: 'consent to future recruitment', answer: 'Yes' }];
console.log('workable saved Yes:', JSON.stringify(fill('I consent to Sunscrapers Sp. z o.o. processing my data for the purposes of future recruitment processes', { kind: 'radio', options: ['YES'], required: true }, savedYes)));

console.log('--- notice (#274 #316 #341 #262) ---');
const f = (label, extra = {}) => ({ id: label, label, kind: 'text', required: true, ...extra });
console.log('normalApply null:', JSON.stringify(a.resolveFields([f('Notice period')], { ...CAND, noticePeriod: null }, [], { normalApply: true }).answers['Notice period']));
const staticProfile = { firstName: 'Anna', lastName: 'Kowalska', email: 'anna@example.com', nationality: 'Polish', languages: 'English C1', yearsOfExperience: 8, eeoPreference: 'prefer_not_to_say' };
const usual = a.resolveFields([f('Notice period'), f('Date available', { kind: 'date' }), f('When can you start?', { id: 'choice', kind: 'select', options: ['Immediately', '1 week', '2 weeks', '1 month'] }), f('Will you require visa sponsorship?', { kind: 'radio', options: ['Yes', 'No'] })], staticProfile, [], { today: new Date(2026, 9, 26) });
console.log('usual:', JSON.stringify(Object.fromEntries(Object.entries(usual.answers).map(([k, v]) => [k, v.value]))), 'open:', JSON.stringify(usual.open.map((o) => o.id)), 'missing:', JSON.stringify(usual.missing.map((m) => m.fact)));
const person = { firstName: 'Ana', lastName: 'Test', country: 'Romania', city: 'Cluj-Napoca' };
const noticeFields = [{ id: 'n', label: 'Notice Period', kind: 'text', required: true }, { id: 's', label: 'When can you start? *', kind: 'text', required: true }];
const assisted = a.resolveFields(noticeFields, person, [], { today: new Date('2026-10-29') });
const auto = a.resolveFields(noticeFields, person, [], { today: new Date('2026-10-29'), autoApply: true });
console.log('assisted:', JSON.stringify(Object.fromEntries(Object.entries(assisted.answers).map(([k, v]) => [k, v.value]))));
console.log('auto:', JSON.stringify(Object.fromEntries(Object.entries(auto.answers).map(([k, v]) => [k, v.value]))), 'open:', JSON.stringify(auto.open.map((o) => o.id)), 'byHand:', auto.byHand.length);

console.log('--- cover letter (#263 #290 #295) ---');
const short = a.resolveFields([{ id: 'message', label: 'Message', kind: 'text', required: false, maxLength: 20 }], CAND, [], { coverLetterText: 'Dear Hiring Team, I am applying for this role.' });
console.log('short message:', JSON.stringify(short.answers.message), 'open:', JSON.stringify(short.open.map((o) => o.id)));
const slider = a.resolveFields([
  { id: 'weeks', label: 'What is your current notice period? * Required', kind: 'range', unit: 'weeks', min: 0, max: 25, required: true },
  { id: 'short', label: 'Short cover letter', kind: 'textarea', maxLength: 20, required: false },
], { ...CAND, noticePeriod: '1_week' }, [], { coverLetterText: 'Dear Hiring Manager,\n\nI am applying for the role.' });
console.log('slider short:', JSON.stringify(slider.answers.short), 'open:', JSON.stringify(slider.open.map((o) => o.id)));
const plan = a.planApiFields([{ id: 'l', label: 'Cover letter', kind: 'textarea', maxLength: 10, required: true }], CAND, [], { today: new Date('2026-11-08'), coverLetterText: 'A letter that is longer than ten characters.' });
console.log('planApi cover letter ai:', plan.ai.length, 'code:', JSON.stringify(plan.code.map((c) => [c.field.id, c.answer.value])), 'manager:', plan.manager.length);

console.log('--- planApi entries (#252 #262 #263) ---');
const API_C = { candidateId: 'c1', firstName: 'Ana', lastName: 'Popescu', email: 'ana@example.com', phone: '+40 264 484 948', city: 'Cluj-Napoca', country: 'Romania', nationality: 'Romanian', gender: 'woman', yearsOfExperience: 6 };
const apiField = (id, label, extra = {}) => ({ id, label, kind: 'text', required: true, ...extra });
const apiPlan = (fields, candidate = API_C, saved = [], extra = {}) => a.planApiFields(fields, candidate, saved, { today: new Date('2026-11-08'), coverLetterText: 'Dear team,\nHello.', ...extra });
console.log('lacking plan:', JSON.stringify(apiPlan([apiField('s', 'Do you need visa sponsorship?', { kind: 'select', options: ['Yes', 'No'] }), apiField('m', 'Expected salary'), apiField('n', 'Notice period')]).ai, null, 1));
console.log('legal plan:', JSON.stringify(apiPlan([apiField('crime', 'Have you ever been convicted of a felony?', { kind: 'radio', options: ['Yes', 'No'] }), apiField('optional', 'Will you take a drug test?', { kind: 'radio', options: ['Yes', 'No'], required: false })]), null, 1));
console.log('short letter plan:', JSON.stringify(apiPlan([apiField('l', 'Cover letter', { kind: 'textarea', maxLength: 10 })], API_C, [], { coverLetterText: 'A letter that is longer than ten characters.' }), null, 1));

const laminar = 'Yes, Laminar Projects can contact me about future job opportunities for up to 2 years';
const sunscrapers = 'I consent to Sunscrapers Sp. z o.o. processing my data for the purposes of future recruitment processes';
const workable = { kind: 'radio', options: ['YES'], required: true };
const rowsFor = (answer, scope = 'manager') => [{ id: 's', scope, questionText: 'Consent to future recruitment', questionKey: 'consent to future recruitment', answer }];
console.log('sunscrapers none:', JSON.stringify(fill(sunscrapers, workable, [])));
console.log('laminar none:', JSON.stringify(fill(laminar, { required: false }, [])));
console.log('laminar candidate No:', JSON.stringify(fill(laminar, {}, [...rowsFor('Yes'), ...rowsFor('No', 'candidate')])));
console.log('SoftServe updates:', JSON.stringify(fill("I would like to get updates on hot vacancies, company's news, events, and more", { required: false }, [])));
console.log('marketing emails:', JSON.stringify(fill('I agree to receive marketing emails', { required: false }, [])));
const arden = a.resolveFields([{ id: 'f', kind: 'checkbox', required: false, label: 'Arden University can use my phone number for recruiting-related communication via SMS.' }, { id: 'visa', kind: 'menu', options: ['British Passport', 'Skilled Worker Visa'], required: true, label: 'Please select what right to work you hold: Some roles may not meet the requirement for a sponsored visa.' }], CAND, []);
console.log('arden test answers:', JSON.stringify(arden.answers), 'open:', JSON.stringify(arden.open.map((o) => o.id)), 'missing:', JSON.stringify(arden.missing));

const up = (extra) => a.resolveFields([{ id: 'upload', kind: 'file', required: true, ...extra }], CAND, []);
for (const entry of [{ label: 'Supporting document' }, { label: 'Portfolio', section: 'Resume' }, { label: 'Resume / Cover letter' }, { label: 'Upload file', section: 'Resume and Cover Letter' }, { label: 'Upload file', section: 'Certificates' }, { label: 'Proof of eligibility' }]) {
  const r = up(entry);
  console.log(JSON.stringify(entry), '->', JSON.stringify(r.answers.upload || null), 'byHand:', r.byHand.length);
}
const generic = a.resolveFields(['a', 'b'].map(id => ({ id, kind: 'file', label: 'Upload file', required: true })), CAND, []);
console.log('two generic:', JSON.stringify(generic.answers), 'byHand:', generic.byHand.length);
const named = a.resolveFields([
  { id: 'resume', kind: 'file', label: 'Resume', required: true },
  { id: 'letter', kind: 'file', label: 'Cover letter', required: true, autofill: true },
  { id: 'support', kind: 'file', label: 'Supporting file', required: true },
], CAND, []);
console.log('named:', JSON.stringify(named.answers), 'byHand:', named.byHand.length);
const teal = a.resolveFields([
  { id: 'autofill', label: 'Autofill from resume', kind: 'file', required: false },
  { id: 'cover', label: 'Cover letter', kind: 'file', required: false },
  { id: 'attach', label: 'Attachment', kind: 'file', required: false },
], CAND, []);
console.log('withOthers:', JSON.stringify(teal.answers));

const ysaved = [];
const yn = (label, who = {}, ctx = {}) => a.resolveFields([{ id: 'q', label, kind: 'radio', options: ['Yes', 'No'], required: true }], { firstName: 'X', ...who }, ysaved, ctx).answers.q?.value;
console.log('over 18 no birthday:', JSON.stringify(yn('Are you over 18?')));
console.log('18 or older:', JSON.stringify(yn('Are you 18 years of age or older?')));
console.log('embargo:', JSON.stringify(yn('Are you a citizen or permanent resident of any country subject to an embargo (including Cuba, Iran, North Korea, Sudan, Syria or Crimea)?')));
console.log('akamai:', JSON.stringify(yn('Have you ever worked for Akamai?')));

const pill = (id, label, extra) => ({ id, label, kind: 'text', required: true, ...extra });
const apiCtx = { today: new Date('2026-11-08'), coverLetterText: 'Letter' };
const legal = a.planApiFields([pill('crime', 'Have you ever been convicted of a felony?', { kind: 'radio', options: ['Yes', 'No'] }), pill('optional', 'Will you take a drug test?', { kind: 'radio', options: ['Yes', 'No'], required: false })], CAND, [], apiCtx);
console.log('legal ai:', legal.ai.length, 'manager:', legal.manager.length, 'code:', legal.code.length);
const lacking = a.planApiFields([pill('s', 'Do you need visa sponsorship?', { kind: 'select', options: ['Yes', 'No'] }), pill('m', 'Expected salary'), pill('n', 'Notice period')], { ...CAND, needsSponsorship: null, salaryExpectationAmount: null }, [], apiCtx);
console.log('lacking:', JSON.stringify(lacking.ai.map((e) => [e.field.id, e.lacking, e.field.hint])));
console.log('--- prompt salary (#282) ---');
const monthlyC = { ...CAND, firstName: 'A', salaryExpectationAmount: 500, salaryExpectationCurrency: 'EUR', salaryExpectationPeriod: 'month' };
const salaryPrompt = a.buildAnswerPrompt({ job: { title: 'DevOps Engineer', company: 'Acme', description: 'Pay: 3,000-4,000 USD per month.' }, candidate: monthlyC, documentsJson: '{}', fields: [{ id: 'Expected salary', label: 'Expected salary', kind: 'number', required: true }], exchangeRates: { base: 'EUR', date: '2026-10-23', rates: { EUR: 1, USD: 1.08, PLN: 4.3 } }, today: new Date(2026, 9, 26) });
console.log('EUR line:', (salaryPrompt.match(/"EUR":\{[^}]*\}/) || ['none'])[0]);
console.log('USD line:', (salaryPrompt.match(/"USD":\{[^}]*\}/) || ['none'])[0]);
console.log('--- salary fields (#278 #314) ---');
const rates = { base: 'EUR', date: '2026-10-23', rates: { EUR: 1, USD: 1.08, PLN: 4.3 } };
const monthly = { ...CAND, salaryExpectationAmount: 500, salaryExpectationCurrency: 'EUR', salaryExpectationPeriod: 'month' };
const fld = (label, extra = {}) => ({ id: label, label, kind: 'text', required: true, ...extra });
const sal = a.resolveFields([fld('Expected hourly rate', { kind: 'number' }), fld('Annual salary expectation', { kind: 'number' }), fld('Daily rate'), fld('Expected monthly salary in USD', { kind: 'number' }), fld('Salary expectation in PLN (gross, per year)'), fld('Salary expectations'), fld('Expected salary', { kind: 'number' })], monthly, [], { exchangeRates: rates });
console.log('278:', JSON.stringify(Object.fromEntries(Object.entries(sal.answers).map(([k, v]) => [k, v.value]))), 'open:', JSON.stringify(sal.open.map((o) => o.id)));
const rate = a.resolveFields([fld('Expected hourly rate', { kind: 'number' })], { ...CAND, salaryExpectationAmount: 70000, salaryExpectationCurrency: 'EUR', salaryExpectationPeriod: 'year' }, [], {});
console.log('314 hourly:', JSON.stringify(rate.answers['Expected hourly rate']));


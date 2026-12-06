// Whether a job's text, or an application form's questions, are clearly NOT in English (2026-12-05, the
// Manager's rule: such jobs are closed and removed by Get JD and Auto Apply). "Never miss an English job"
// comes first: only a clear signal counts (enough words, one other language far ahead of English);
// a short, empty or mixed text is "unsure", and an unsure text is always kept.
// Counted by small, common words (and, for forms, the usual form words), never by the page's menus:
// the callers pass only the job description or the form's own question labels.
(function attachTextLanguage(global) {
  const WORDS = {
    en: 'the and of to for with you your our we are is be will this that in on as have has an or at by from not can would should what which who how do does years experience team work role please about also more their they all if may must able'.split(' '),
    de: 'und der die das den dem des mit für fur ist sind wir sie ihr ihre ihren unser unsere unseren eine einen einem einer nicht auch bei auf zu zum zur von oder wie werden wird haben hast hat kannst können sowie über uber dich dein deine du jahre erfahrung bewerbung'.split(' '),
    fr: 'et le la les des du un une est sont nous vous votre vos notre nos pour avec dans sur par pas plus être etre avez avoir ce cette ces qui que leur aux au ou chez expérience experience poste candidature'.split(' '),
    es: 'el la los las y del un una es son nosotros nuestro nuestra nuestros tu tus su sus para con en por que como más mas está estás tienes tiene experiencia años puesto trabajo equipo eres sobre'.split(' '),
    it: 'il lo la gli le di del della dei delle un una è sono noi siamo nostro nostra tuo tua con per che come più nel nella esperienza anni lavoro sei hai'.split(' '),
    pt: 'os as do da dos das um uma é são nós nosso nossa você seu sua com para em no na por que como mais experiência anos trabalho equipe vaga'.split(' '),
    nl: 'de het een en van voor met je jij jouw wij ons onze is zijn bent niet ook bij op naar dat die wat ervaring jaar werk functie'.split(' '),
    pl: 'w z na do się nie jest są oraz dla jak czy że od po przez naszego nasz nasza nasze twoje twój jesteś masz będziesz lat doświadczenie doświadczenia pracy praca zespół zespołu wymagania oferujemy'.split(' '),
    ro: 'și si în cu pentru de la din pe este sunt noi echipa experiență experienta ani lucru postul care sau mai cel'.split(' '),
    sv: 'och att det som är en ett för med på av till vi du din ditt har inte erfarenhet år arbete tjänsten'.split(' '),
    da: 'og at det som er en et for med på af til vi du din dit har ikke erfaring år arbejde stillingen'.split(' '),
    cs: 've se na je jsou pro do z ze jak že nebo naše náš vaše let zkušenosti práce tým'.split(' '),
    tr: 've bir bu için ile da de mi ne değil olarak olan çok daha sen siz biz bizim sizin deneyim yıl iş ekip pozisyon',
    hu: 'és az egy hogy van nem is meg mint vagy már tapasztalat év munka csapat'.split(' '),
  };
  // Words of an application form's own questions (Teamtailor's Spanish "Nombre* Obligatorio", a Polish
  // "Kiedy możesz do nas dołączyć?"), which have few small words.
  const FORM_WORDS = {
    en: 'name first last email phone address city country resume cover letter salary expectations notice period start linkedin website upload attach file why when where',
    de: 'vorname nachname telefon telefonnummer adresse straße strasse stadt ort land lebenslauf anschreiben pflichtfeld erforderlich gehaltsvorstellung kündigungsfrist eintrittsdatum nachricht',
    fr: 'prénom prenom nom téléphone telephone adresse ville pays lettre motivation obligatoire facultatif prétentions salariales préavis disponibilité courriel',
    es: 'nombre apellido apellidos correo electrónico electronico teléfono telefono dirección direccion ciudad país pais carta motivación motivacion obligatorio opcional currículum curriculum salarial disponibilidad mensaje',
    it: 'cognome telefono indirizzo città citta paese lettera presentazione obbligatorio facoltativo curriculum stipendio disponibilità messaggio',
    pt: 'nome sobrenome apelido telefone endereço endereco cidade país pais carta apresentação obrigatório obrigatorio currículo curriculo salarial disponibilidade mensagem',
    nl: 'voornaam achternaam telefoonnummer adres woonplaats land motivatiebrief verplicht optioneel salarisindicatie beschikbaarheid bericht',
    pl: 'imię imie nazwisko telefon adres miasto kraj list motywacyjny wymagane opcjonalne wynagrodzenie oczekiwania finansowe kiedy możesz dołączyć ile czy jesteś mówisz płynnie wiadomość',
    ro: 'prenume nume telefon adresă adresa oraș oras țară tara scrisoare intenție obligatoriu opțional salariu disponibilitate mesaj',
    tr: 'adınız soyadınız ad soyad telefon e-posta eposta adres şehir şehirde ülke özgeçmiş zorunlu isteğe bağlı maaş beklentiniz hangi yaşıyorsun nerede başlayabilirsiniz',
    sv: 'förnamn efternamn telefonnummer adress ort personligt brev obligatorisk valfri lön',
  };
  const sets = (table) => Object.fromEntries(Object.entries(table).map(([lang, list]) => [lang, new Set(Array.isArray(list) ? list : list.split(' '))]));
  const SMALL = sets(WORDS);
  const FORM = sets(FORM_WORDS);

  // A site's own required/optional mark ("* Required" after every French question on Teamtailor, 2026-12-05) is the
  // platform's word, not the employer's: never counted for any language.
  const MARKS = new Set('required optional mandatory obligatorio obligatoria obligatoire facultatif opcional pflichtfeld erforderlich wymagane opcjonalne obrigatório obrigatorio obbligatorio facoltativo obligatoriu verplicht optioneel zorunlu obligatoriskt obligatorisk valfritt valfri påkrævet påkrevd pakollinen'.split(' '));
  function tokens(text) {
    return (String(text || '').toLowerCase().normalize('NFC').match(/[\p{L}]+/gu) || []).filter((word) => !MARKS.has(word));
  }

  function counts(words, tables) {
    const hits = {};
    for (const lang of Object.keys(SMALL)) hits[lang] = 0;
    for (const word of words) {
      for (const table of tables) {
        for (const [lang, set] of Object.entries(table)) if (set.has(word)) hits[lang] += 1;
      }
    }
    return hits;
  }

  /**
   * { verdict: 'english' | 'foreign' | 'unsure', language, english, other, words }.
   * kind 'description' (a job's text) or 'form' (an application form's question labels).
   */
  function judge(text, kind = 'description') {
    const words = tokens(text);
    const form = kind === 'form';
    const hits = counts(words, form ? [SMALL, FORM] : [SMALL]);
    const english = hits.en;
    let language = '';
    let other = 0;
    for (const [lang, count] of Object.entries(hits)) {
      if (lang !== 'en' && count > other) { language = lang; other = count; }
    }
    // A clear foreign text: enough words, the other language well ahead, and little English. A form's
    // questions are short, so fewer words are enough there.
    const minWords = form ? 6 : 60;
    const minOther = form ? 5 : 15;
    const foreign = words.length >= minWords && other >= minOther && english <= other * (form ? 0.25 : 0.2) && english < (form ? 6 : 25);
    const englishClear = english >= (form ? 3 : 10) && english >= other * 0.5;
    return { verdict: foreign ? 'foreign' : englishClear ? 'english' : 'unsure', language: foreign ? language : '', english, other, words: words.length };
  }

  const NAMES = { de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese', nl: 'Dutch', pl: 'Polish', ro: 'Romanian', sv: 'Swedish', da: 'Danish', cs: 'Czech', hu: 'Hungarian', tr: 'Turkish' };
  const api = { judge, languageName: (code) => NAMES[code] || 'another language' };
  global.__qtsTextLanguage = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);

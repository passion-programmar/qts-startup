const assert = require('node:assert/strict');
const test = require('node:test');

const previousWindow = global.window;
const previousSelf = global.self;
global.window = global;
global.self = global;
const handoff = require('./chatgpt-composer-handoff');
if (previousWindow === undefined) delete global.window;
else global.window = previousWindow;
if (previousSelf === undefined) delete global.self;
else global.self = previousSelf;

test('matches the assistant turn following the exact Generation marker', () => {
  const previousDocument = global.document;
  const previousNode = global.Node;
  const generationId = '807bc8f8-64c3-4072-936a-598ffe85af8b';
  const marker = `QTS_GENERATION_ID: ${generationId}`;
  const earlierAssistant = { innerText: 'Old response' };
  const userMessage = {
    innerText: marker,
    compareDocumentPosition(node) {
      return node === earlierAssistant ? 2 : 4;
    },
  };
  const matchingAssistant = {
    innerText: 'Current response',
    compareDocumentPosition() {
      return 2;
    },
  };
  const laterAssistant = {
    innerText: 'Unrelated later response',
    compareDocumentPosition(node) {
      return node === matchingAssistant ? 2 : 4;
    },
  };

  global.Node = {
    DOCUMENT_POSITION_FOLLOWING: 4,
  };
  global.document = {
    querySelectorAll(selector) {
      if (selector.includes('assistant')) return [earlierAssistant, matchingAssistant, laterAssistant];
      if (selector.includes('user')) return [userMessage];
      return [];
    },
  };

  try {
    assert.equal(
      handoff.findAssistantResponseForTask(generationId),
      matchingAssistant,
    );
    assert.equal(handoff.findAssistantResponseForTask('invalid'), null);
  } finally {
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousNode === undefined) delete global.Node;
    else global.Node = previousNode;
  }
});

test('a long answer split over two assistant messages is read as one answer', () => {
  const previousDocument = global.document;
  const previousNode = global.Node;
  const generationId = '807bc8f8-64c3-4072-936a-598ffe85af8b';
  const firstPart = {
    innerText: '{"resume":{"name":"A"}',
    compareDocumentPosition(node) {
      return node === secondPart ? 4 : 2;
    },
  };
  const secondPart = {
    innerText: ',"coverLetter":{"body":"B"}}',
    compareDocumentPosition() {
      return 2;
    },
  };
  const prompt = {
    innerText: `QTS_GENERATION_ID: ${generationId}`,
    compareDocumentPosition(node) {
      return node === firstPart || node === secondPart ? 4 : 2;
    },
  };
  global.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
  global.document = {
    querySelectorAll(selector) {
      if (selector.includes('assistant')) return [firstPart, secondPart];
      if (selector.includes('user')) return [prompt];
      return [];
    },
  };
  try {
    assert.deepEqual(handoff.findAssistantResponsesForTask(generationId, 1), [firstPart, secondPart]);
    assert.equal(handoff.findAssistantResponseForTask(generationId, 1), firstPart);
  } finally {
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousNode === undefined) delete global.Node;
    else global.Node = previousNode;
  }
});

test('saved Dil assistant containers are recognized as task responses', () => {
  const previousDocument = global.document;
  const previousNode = global.Node;
  const generationId = '6b7a7500-ed09-49d0-a709-b5438f0ccde1';
  const prompt = { innerText: `QTS_GENERATION_ID: ${generationId}`, compareDocumentPosition: () => 4 };
  const response = { innerText: '{"resume":{"name":"Denis Adrian"},"coverLetter":{"targetRole":"Engineer","bodyParagraphs":["P"]}}', compareDocumentPosition: () => 2 };
  global.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
  global.document = {
    querySelectorAll(selector) {
      if (selector.includes('[data-dil-response]')) return [response];
      if (selector.includes('assistant')) return [];
      if (selector.includes('user')) return [prompt];
      return [];
    },
  };
  try {
    assert.deepEqual(handoff.findAssistantResponsesForTask(generationId, 1), [response]);
  } finally {
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousNode === undefined) delete global.Node;
    else global.Node = previousNode;
  }
});

test('the task answer code blocks are read when the message markup is unknown', () => {
  const previousDocument = global.document;
  const previousNode = global.Node;
  const generationId = '807bc8f8-64c3-4072-936a-598ffe85af8b';
  const prompt = {
    innerText: `QTS_GENERATION_ID: ${generationId}`,
    compareDocumentPosition: () => 4,
  };
  const block = {
    innerText: '{"resume":{"name":"A"},"coverLetter":{"body":"B"}}',
    closest: () => null,
    compareDocumentPosition: () => 2,
  };
  global.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
  global.document = {
    querySelectorAll(selector) {
      if (selector.includes('assistant')) return [];
      if (selector.includes('user')) return [prompt];
      if (selector === 'pre') return [block];
      return [];
    },
  };
  try {
    assert.deepEqual(handoff.findTaskAnswerBlocks(generationId, 1), [block.innerText]);
  } finally {
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousNode === undefined) delete global.Node;
    else global.Node = previousNode;
  }
});
test('the prompt’s own code block is not read as the answer', () => {
  const previousDocument = global.document;
  const previousNode = global.Node;
  const generationId = '807bc8f8-64c3-4072-936a-598ffe85af8b';
  const prompt = {
    innerText: `QTS_GENERATION_ID: ${generationId}\nUse this output shape.`,
    compareDocumentPosition: () => 4,
  };
  // The prompt shows the output shape inside its own message; the answer is not there yet.
  const promptBlock = {
    innerText: '{"resume":{"name":""},"coverLetter":{"bodyParagraphs":[""]}}',
    closest: (selector) => (selector.includes('data-message-author-role') ? prompt : null),
    compareDocumentPosition: () => 2,
  };
  global.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
  global.document = {
    querySelectorAll(selector) {
      if (selector.includes('assistant')) return [];
      if (selector.includes('user')) return [prompt];
      if (selector === 'pre') return [promptBlock];
      return [];
    },
  };
  try {
    assert.deepEqual(handoff.findTaskAnswerBlocks(generationId, 1), []);
  } finally {
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousNode === undefined) delete global.Node;
    else global.Node = previousNode;
  }
});

test('a sent follow-up remains isolated when ChatGPT changes user-message markup', () => {
  const previousDocument = global.document;
  const previousNode = global.Node;
  const generationId = '807bc8f8-64c3-4072-936a-598ffe85af8b';
  const marker = `QTS_GENERATION_ID: ${generationId}`;
  const firstPrompt = { innerText: `${marker}\nWrite the résumé.`, compareDocumentPosition: () => 4 };
  const firstAnswer = { innerText: '{"resume":{"name":"Old"}}', compareDocumentPosition: () => 2 };
  const followUp = { innerText: `${marker}\nCorrect the JSON.`, compareDocumentPosition: (node) => node === correctedAnswer ? 4 : 2 };
  const correctedAnswer = { innerText: '{"resume":{"name":"Correct"},"coverLetter":{"body":"New"}}', compareDocumentPosition: () => 2 };

  global.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
  global.document = {
    querySelectorAll(selector) {
      if (selector.includes('assistant')) return [firstAnswer, correctedAnswer];
      if (selector.includes('user')) return [firstPrompt, followUp];
      return [];
    },
  };

  try {
    assert.equal(handoff.countTaskMessages(generationId), 2);
    const responses = handoff.findAssistantResponsesForTask(generationId, 2);
    assert.deepEqual(responses, [correctedAnswer]);
  } finally {
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousNode === undefined) delete global.Node;
    else global.Node = previousNode;
  }
});

test('a follow-up that never left the box is not answered by the reply to the first prompt', () => {
  const previousDocument = global.document;
  const previousNode = global.Node;
  const generationId = '807bc8f8-64c3-4072-936a-598ffe85af8b';
  const prompt = { innerText: `QTS_GENERATION_ID: ${generationId}\nWrite the résumé.`, compareDocumentPosition: () => 4 };
  const firstAnswer = { innerText: '{"resume":{}}', compareDocumentPosition: () => 2 };
  global.Node = { DOCUMENT_POSITION_FOLLOWING: 4 };
  global.document = {
    querySelectorAll(selector) {
      if (selector.includes('assistant')) return [firstAnswer];
      if (selector.includes('user')) return [prompt];
      return [];
    },
  };
  try {
    assert.equal(handoff.countTaskMessages(generationId), 1);
    // The first prompt's answer, while only the first prompt is wanted.
    assert.equal(handoff.findAssistantResponseForTask(generationId, 1), firstAnswer);
    // The follow-up (the task's second message) is still in the box: no answer yet.
    assert.equal(handoff.findAssistantResponseForTask(generationId, 2), null);
  } finally {
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
    if (previousNode === undefined) delete global.Node;
    else global.Node = previousNode;
  }
});

// browser.decide: one closed-set verdict (yes/no, one of a few choices, a 1-5 score) from the
// decision model picked on Graft's Models page. One fast call that returns probabilities, for
// sweeps, watcher checks and gates that need a verdict, not prose. Its spend goes to the ledger.

export const browserDecideApi = `
var __decide = async (question, options = {}) => {
  var text = String(question || '').trim();
  if (!text) throw new Error('INVALID_INPUT: browser.decide needs a question');
  var choices = Array.isArray(options.choices) ? options.choices.map(String).filter(Boolean) : [];
  var ask = options.score ? {type: 'score', instructions: text, criteria: ['1', '2', '3', '4', '5']}
    : choices.length >= 2 ? {type: 'choice', instructions: text, criteria: Object.fromEntries(choices.map((c) => [c, c]))}
    : {type: 'bool', instructions: text, criteria: {true: 'yes', false: 'no'}};
  var about = options.about === undefined ? {} : (options.about && typeof options.about === 'object' && !Array.isArray(options.about) ? options.about : {value: options.about});
  var result = await __call({decide: {answer: ask}, about});
  var answer = result && result.answers && result.answers.answer;
  if (!answer) throw new Error((result && result.errorMessage) || 'DECISION_FAILED: no answer');
  if (answer.type === 'bool') return {yes: Number(answer.probability) >= 0.5, probability: Number(answer.probability), model: result.provider ? result.provider + '/' + result.model : result.model};
  if (answer.type === 'choice') return {choice: answer.choice, confidence: Number(answer.confidence), model: result.provider ? result.provider + '/' + result.model : result.model};
  return {score: Number(answer.score), confidence: Number(answer.confidence), model: result.provider ? result.provider + '/' + result.model : result.model};
};
browser = Object.freeze(Object.assign({}, browser, {decide: __decide}));
`;

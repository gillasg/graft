// page.console and page.fileChooser for browser_code, kept out of code-api.ts so it stays small.
// Evaluated in the same realm as code-api.ts (__step, __event, __saveMedia, browser.page).
export const browserConsoleApi = `
// The tab's console is a rolling ring of the last 1,000 lines and uncaught errors, each with its
// time (at, epoch ms). Capture is off until asked for, because the Runtime domain is detectable:
// the first page.console() call (or console.start()) turns it on for this tab.
function __consoleFilter(entries, options) {
  var levels = options.errors ? ['error', 'exception', 'assert'] : options.level ? [].concat(options.level).map(String) : null;
  if (levels) entries = entries.filter((entry) => levels.some((level) => String(entry.level || '').includes(level)));
  var match = options.match;
  if (match !== undefined) entries = entries.filter((entry) => match instanceof RegExp ? match.test(entry.text) : String(entry.text).includes(String(match)));
  if (typeof options.since === 'number') entries = entries.filter((entry) => (entry.at || 0) > options.since);
  if (options.limit) entries = entries.slice(-Math.max(1, Number(options.limit) || 1));
  return entries;
}
function __pageConsole(target) {
  var read = async (options = {}) => {
    var entries = (await __step({op:"diagnostics", target, clear: !!options.clear})).data.console || [];
    return __consoleFilter(entries, options);
  };
  read.start = async () => (await __step({op:"console", target, action:"start"})).data;
  read.stop = async () => (await __step({op:"console", target, action:"stop"})).data;
  read.state = async () => (await __step({op:"console", target, action:"status"})).data;
  return read;
}
// A native file picker opened by a button (no visible input, or one made in script): clicking it
// with the chooser intercepted, then giving the files to the input that asked. trigger is a
// selector, a locator or an async function that opens the picker.
function __pageFileChooser(target) {
  return async (trigger, files, options = {}) => {
    var local = [];
    for (var file of [].concat(files ?? [])) local.push(__isMediaUrl(file) ? (await __saveMedia(target, file, {folder:'uploads'}))[0].saved : file);
    if (!local.length) throw Error('INVALID_INPUT: page.fileChooser(trigger, files) needs at least one file');
    var wait = __event(target, 'Page.fileChooserOpened', {timeoutMs: options.timeoutMs ?? 10000});
    await wait.ready;
    try {
      if (typeof trigger === 'function') await trigger();
      else if (trigger && typeof trigger.click === 'function') await trigger.click();
      else await browser.page(target).click(trigger);
    } catch (error) { await wait.dispose().catch(() => {}); throw error; }
    var opened;
    try { opened = (await wait).params || {}; }
    catch (error) { throw Error('FILE_CHOOSER_NOT_OPENED: no file picker opened after the click; try page.upload(selector, files) on the input'); }
    if (!opened.backendNodeId) throw Error('FILE_CHOOSER_NO_INPUT: the picker has no file input behind it');
    if (opened.mode === 'selectSingle' && local.length > 1) throw Error('FILE_CHOOSER_SINGLE: this picker takes one file; pass one');
    await __step({op:'upload', target, backendNodeId: opened.backendNodeId, files: local});
    return {mode: opened.mode || 'selectSingle', files: local};
  };
}
`;

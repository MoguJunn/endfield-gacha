import { parseImportFileContent } from './dataImportFileParser.js';

self.onmessage = async ({ data: { content, options } }) => {
  try {
    self.postMessage({ value: await parseImportFileContent(content, options) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};

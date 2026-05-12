#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

// Default PDF used when no path is passed on the command line.
const defaultPdfPath = path.resolve(repoRoot, 'examples', 'highlighted-demo.pdf');
// First argument: PDF path. If omitted, we use the example PDF.
const inputPath = process.argv[2] || defaultPdfPath;
// Second argument: page number to inspect.
const pageNumber = Number(process.argv[3] || '1');
// PDF.js in Node needs to know where the standard fonts and cmaps live.
const standardFontDataUrl = pathToFileURL(
  `${path.resolve(repoRoot, 'node_modules', 'pdfjs-dist', 'standard_fonts')}${path.sep}`
).href;
const cMapUrl = pathToFileURL(`${path.resolve(repoRoot, 'node_modules', 'pdfjs-dist', 'cmaps')}${path.sep}`).href;

// Resolve the path so both absolute and relative inputs work.
const resolvedPath = path.isAbsolute(inputPath)
  ? inputPath
  : path.resolve(repoRoot, inputPath);

// Fail fast if the file does not exist.
if (!fs.existsSync(resolvedPath)) {
  console.error(`PDF not found: ${resolvedPath}`);
  process.exit(1);
}

// Group text items into lines using the Y coordinate.
// This turns a flat list of fragments into something easier to read.
function groupTextItemsByLine(items, tolerance = 2.5) {
  const sorted = items
    .filter((item) => item.str)
    .slice()
    .sort((a, b) => a.transform[5] - b.transform[5] || a.transform[4] - b.transform[4]);

  const lines = [];

  for (const item of sorted) {
    const y = item.transform[5];
    // Look for an existing line with a very similar Y position.
    const line = lines.find((entry) => Math.abs(entry.y - y) <= tolerance);

    if (line) {
      line.items.push(item);
      continue;
    }

    lines.push({ y, items: [item] });
  }

  return lines
    .map((line) => ({
      y: line.y,
      // Within each line, sort left to right.
      items: line.items.slice().sort((a, b) => a.transform[4] - b.transform[4]),
    }))
    .sort((a, b) => b.y - a.y);
}

// Reconstruct a line by guessing when to insert spaces between items.
// This is not perfect, but it shows how a simple heuristic can improve readability.
function reconstructLine(items) {
  if (items.length === 0) {
    return '';
  }

  let text = items[0].str;

  for (let index = 1; index < items.length; index += 1) {
    const previous = items[index - 1];
    const current = items[index];
    // Measure the gap between the end of the previous item and the start of the next one.
    const previousEnd = previous.transform[4] + previous.width;
    const gap = current.transform[4] - previousEnd;
    // If the gap is large enough, assume a word boundary.
    const needsSpace = gap > 6 && !/^[.,;:!?]$/.test(current.str);
    text += `${needsSpace ? ' ' : ''}${current.str}`;
  }

  return text;
}

// Main flow: open the PDF, extract text, and print the results.
async function main() {
  // Read the PDF file as bytes so it can be passed to PDF.js.
  const data = new Uint8Array(fs.readFileSync(resolvedPath));
  const loadingTask = getDocument({
    data,
    cMapUrl,
    cMapPacked: true,
    standardFontDataUrl,
  });
  const pdf = await loadingTask.promise;

  // Make sure the requested page exists.
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pdf.numPages) {
    throw new Error(`Page number must be between 1 and ${pdf.numPages}`);
  }

  // Extract the raw text content from the page.
  const page = await pdf.getPage(pageNumber);
  const textContent = await page.getTextContent({
    includeMarkedContent: false,
    disableNormalization: false,
  });

  // Keep only items that actually contain text.
  const textItems = textContent.items.filter((item) => item.str);
  // Organize items into lines before reconstruction.
  const groupedLines = groupTextItemsByLine(textItems);
  // Naive form: just join everything with spaces.
  const naiveText = textItems.map((item) => item.str).join(' ');
  // Heuristic form: try to rebuild reading order line by line.
  const reconstructedText = groupedLines.map((line) => reconstructLine(line.items)).join('\n');

  console.log(`PDF: ${resolvedPath}`);
  console.log(`Page: ${pageNumber}/${pdf.numPages}`);
  console.log(`Text items: ${textItems.length}`);
  console.log('');

  // If there is no text, the page is probably image-based and would need OCR.
  if (textItems.length === 0) {
    console.log('No extractable text items found on this page.');
    console.log('This usually means the page is image-based and needs OCR.');
    return;
  }

  console.log('Raw text runs:');
  // Show each raw fragment with its coordinates.
  for (const [index, item] of textItems.entries()) {
    console.log(
      `${String(index + 1).padStart(2, '0')}. "${item.str}" x=${item.transform[4].toFixed(1)} y=${item.transform[5].toFixed(1)} width=${item.width.toFixed(1)}`
    );
  }

  console.log('');
  console.log('Naive join:');
  console.log(naiveText);
  console.log('');
  console.log('Reconstructed lines:');
  console.log(reconstructedText || '(empty)');
}

// Run the main process and print a readable error if something fails.
main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});

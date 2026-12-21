/**
 * Splits prose containing Markdown inline code backticks (`token`) into
 * structured plain-text and code-span tokens without producing HTML markup.
 * - Unpaired single backticks remain plain text.
 * - Empty or whitespace-only backtick pairs remain plain text without corrupting later spans.
 * - HTML-like sequences remain raw strings for safe React text rendering.
 *
 * @param {string | null | undefined} text
 * @returns {Array<{ type: 'text' | 'code', value: string }>}
 */
export function tokenizeInlineCode(text) {
    if (text === null || text === undefined) return [];
    const source = String(text);
    if (!source) return [];

    const tokens = [];
    let lastIndex = 0;

    for (let i = 0; i < source.length; i += 1) {
        if (source[i] !== '`') {
            continue;
        }

        let closingIndex = i + 1;
        while (
            closingIndex < source.length &&
            source[closingIndex] !== '`' &&
            source[closingIndex] !== '\n'
        ) {
            closingIndex += 1;
        }

        if (closingIndex >= source.length || source[closingIndex] === '\n') {
            i = closingIndex;
            continue;
        }

        const codeText = source.slice(i + 1, closingIndex);
        if (!codeText.trim()) {
            i = closingIndex;
            continue;
        }

        if (i > lastIndex) {
            tokens.push({
                type: 'text',
                value: source.slice(lastIndex, i)
            });
        }
        tokens.push({
            type: 'code',
            value: codeText
        });
        lastIndex = closingIndex + 1;
        i = closingIndex;
    }

    if (lastIndex < source.length) {
        tokens.push({
            type: 'text',
            value: source.slice(lastIndex)
        });
    }

    return tokens;
}

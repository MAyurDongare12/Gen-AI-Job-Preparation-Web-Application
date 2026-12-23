/**
 * Portfolio Auditor submission validation and truthful score display state resolver.
 * Preserves legitimate numeric scores of 0 while distinguishing missing scores,
 * insufficient submissions, and unavailable AI evaluations.
 */

export function hasSubstantivePortfolioText(rawText, { minLength = 15, isCode = false } = {}) {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return false;

    const withoutUrls = trimmed.replace(/https?:\/\/\S+/gi, ' ');
    const withoutRepeatedPunct = withoutUrls.replace(/([^\p{L}\p{N}\s])\1{3,}/gu, ' ');
    const compact = withoutRepeatedPunct.replace(/\s+/g, ' ').trim();

    if (compact.length < minLength) {
        return false;
    }

    const letters = compact.match(/\p{L}/gu) || [];
    const alnum = compact.match(/[\p{L}\p{N}]/gu) || [];
    const minLetters = isCode ? 2 : 6;
    const minAlnum = isCode ? 4 : 8;

    if (letters.length < minLetters || alnum.length < minAlnum) {
        return false;
    }

    const uniqueAlnum = new Set(alnum.map((ch) => ch.toLowerCase()));
    if (uniqueAlnum.size < 3) {
        return false;
    }

    const words = compact.toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [];
    const uniqueWords = new Set(words);
    if (words.length >= 4 && uniqueWords.size <= 2 && uniqueWords.size / words.length < 0.4) {
        return false;
    }

    return true;
}

export function validatePortfolioForm({
    repoUrl = '',
    codeSnippet = '',
    projectDescription = '',
    targetRole = ''
} = {}) {
    const cleanRole = String(targetRole || '').trim();
    const cleanRepoUrl = String(repoUrl || '').trim();
    const cleanCodeSnippet = String(codeSnippet || '').trim();
    const cleanProjectDescription = String(projectDescription || '').trim();

    if (!cleanRole) {
        return {
            valid: false,
            error: 'Please enter your target engineering role.'
        };
    }

    if (cleanRepoUrl) {
        let parsedUrl;
        try {
            if (/[\s"'<>\\]/.test(cleanRepoUrl)) {
                throw new Error('Invalid characters');
            }
            parsedUrl = new URL(cleanRepoUrl);
        } catch {
            return {
                valid: false,
                error: 'Please provide a valid HTTP/HTTPS repository or project URL.'
            };
        }
        if (!['https:', 'http:'].includes(parsedUrl.protocol) || !parsedUrl.hostname || !parsedUrl.hostname.includes('.')) {
            return {
                valid: false,
                error: 'Please provide a valid public HTTP/HTTPS repository URL.'
            };
        }
    }

    const hasValidDescription = hasSubstantivePortfolioText(cleanProjectDescription, { minLength: 15, isCode: false });
    const hasValidCode = hasSubstantivePortfolioText(cleanCodeSnippet, { minLength: 20, isCode: true });
    if (!hasValidDescription && !hasValidCode) {
        return {
            valid: false,
            error: 'Please provide a meaningful project description (at least 15 characters) or a substantive code snippet (at least 20 characters). Repository URLs and repetitive filler do not substitute for evidence.'
        };
    }

    return {
        valid: true,
        cleanRole,
        cleanRepoUrl,
        cleanCodeSnippet,
        cleanProjectDescription
    };
}

export function resolvePortfolioDisplayState({
    isLoading = false,
    error = null,
    auditData = null
} = {}) {
    if (isLoading) {
        return {
            state: 'loading',
            hasNumericScore: false,
            numericScore: null,
            scoreText: '--',
            scoreBadgeText: '-- / 100',
            statusLabel: 'Scrutinizing Architecture...'
        };
    }

    if (error || auditData?.auditStatus === 'ai_unavailable') {
        return {
            state: 'unavailable',
            hasNumericScore: false,
            numericScore: null,
            scoreText: '--',
            scoreBadgeText: '-- / 100',
            statusLabel: 'Evaluation Unavailable'
        };
    }

    if (auditData?.auditStatus === 'insufficient_data') {
        return {
            state: 'insufficient_data',
            hasNumericScore: false,
            numericScore: null,
            scoreText: '--',
            scoreBadgeText: '-- / 100',
            statusLabel: 'Insufficient Evidence'
        };
    }

    if (!auditData) {
        return {
            state: 'idle',
            hasNumericScore: false,
            numericScore: null,
            scoreText: '--',
            scoreBadgeText: '-- / 100',
            statusLabel: 'Awaiting Submission'
        };
    }

    const rawScore = auditData.repoSummary?.overallScore;
    if (typeof rawScore === 'number' && Number.isFinite(rawScore)) {
        const clampedScore = Math.max(0, Math.min(100, Math.round(rawScore)));
        return {
            state: 'evaluated',
            hasNumericScore: true,
            numericScore: clampedScore,
            scoreText: String(clampedScore),
            scoreBadgeText: `${clampedScore} / 100`,
            statusLabel: clampedScore >= 85 ? 'Strong Readiness' : clampedScore >= 70 ? 'Moderate Readiness' : 'Needs Improvement'
        };
    }

    return {
        state: 'missing_score',
        hasNumericScore: false,
        numericScore: null,
        scoreText: '--',
        scoreBadgeText: '-- / 100',
        statusLabel: 'Score Not Provided'
    };
}

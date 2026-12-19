/**
 * Portfolio Auditor submission validation and truthful score display state resolver.
 * Preserves legitimate numeric scores of 0 while distinguishing missing scores,
 * insufficient submissions, and unavailable AI evaluations.
 */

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

    const hasEvidence = Boolean(cleanRepoUrl) || cleanProjectDescription.length >= 15 || cleanCodeSnippet.length >= 20;
    if (!hasEvidence) {
        return {
            valid: false,
            error: 'Please provide a valid repository URL, a project description (at least 15 characters), or a code snippet (at least 20 characters).'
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

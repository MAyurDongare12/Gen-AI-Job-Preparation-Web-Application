const CALCULATED_ATS_STATUSES = new Set(['strong', 'moderate', 'needs_work', 'calculated']);

/**
 * Resolve the truthful UI display state for the ATS resume scorecard.
 * Keeps a genuine calculated score of 0 strictly distinct from
 * insufficient_data, pending_inspection, loading, and calculation_failure.
 */
export function resolveAtsDisplayState({
    isLoading = false,
    error = null,
    atsScore = null,
    atsStatus = null
} = {}) {
    if (
        error ||
        atsStatus === 'calculation_failure' ||
        atsStatus === 'failed' ||
        atsStatus === 'error'
    ) {
        return {
            state: 'calculation_failure',
            hasNumericScore: false,
            scoreText: '--',
            scoreBadgeText: '-- / 100',
            sidebarLabel: 'Calculation Failed',
            statusLabel: 'Calculation Failed'
        };
    }

    if (atsStatus === 'insufficient_data') {
        return {
            state: 'insufficient_data',
            hasNumericScore: false,
            scoreText: '--',
            scoreBadgeText: '-- / 100',
            sidebarLabel: 'Insufficient data',
            statusLabel: 'Insufficient data'
        };
    }

    if (
        CALCULATED_ATS_STATUSES.has(atsStatus) &&
        typeof atsScore === 'number' &&
        Number.isFinite(atsScore)
    ) {
        const clampedScore = Math.max(0, Math.min(100, Math.round(atsScore)));
        const statusLabel =
            clampedScore >= 75
                ? 'ATS Optimized'
                : clampedScore >= 45
                    ? 'Needs Tuning'
                    : 'Low Match';
        return {
            state: 'calculated',
            hasNumericScore: true,
            numericScore: clampedScore,
            scoreText: String(clampedScore),
            scoreBadgeText: `${clampedScore} / 100`,
            sidebarLabel: 'ATS Score',
            statusLabel
        };
    }

    if (isLoading) {
        return {
            state: 'loading',
            hasNumericScore: false,
            scoreText: '--',
            scoreBadgeText: '-- / 100',
            sidebarLabel: 'Inspecting...',
            statusLabel: 'Inspecting...'
        };
    }

    return {
        state: 'pending_inspection',
        hasNumericScore: false,
        scoreText: '--',
        scoreBadgeText: '-- / 100',
        sidebarLabel: 'Pending Inspection',
        statusLabel: 'Pending Inspection'
    };
}


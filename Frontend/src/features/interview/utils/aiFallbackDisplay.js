/**
 * Helper utilities for transparently communicating when CareerAI displays
 * deterministic baseline fallback content instead of a live AI-generated result.
 */

const FALLBACK_MESSAGES = {
    report: {
        title: 'Baseline Preparation Plan Active',
        message: 'Live AI generation was unavailable, so this interview dossier was built using a deterministic baseline study plan rather than live Gemini analysis.'
    },
    mock: {
        title: 'Baseline Feedback Active',
        message: 'Live AI evaluation was unavailable, so this mock interview review reflects standard deterministic coaching prompts rather than Gemini analysis.'
    },
    star: {
        title: 'Baseline STAR Guidance Active',
        message: 'Live AI grading was unavailable, so this STAR breakdown uses standard deterministic coaching guidance rather than Gemini analysis.'
    },
    salary: {
        title: 'Deterministic Negotiation Template Active',
        message: 'Live AI simulation was unavailable, so this negotiation guidance and reference range come from a deterministic baseline calculator rather than Gemini AI.'
    },
    company: {
        title: 'Baseline Preparation Template Active',
        message: 'Live AI dossier synthesis was unavailable, so these interview loop stages and questions come from a general engineering template rather than live Gemini analysis.'
    },
    referral: {
        title: 'Baseline Outreach Templates Active',
        message: 'Live AI outreach synthesis was unavailable, so these messages use deterministic grounded templates rather than live Gemini generation.'
    },
    default: {
        title: 'Baseline Fallback Guidance Active',
        message: 'Live AI generation was unavailable, so deterministic baseline guidance is displayed instead of a live AI-generated result.'
    }
};

const UNKNOWN_PROVENANCE_NOTICE = {
    title: 'Legacy Record — Generation Provenance Unrecorded',
    message: 'This saved item does not include generation metadata (common for records created before provenance tracking), so it is classified as unknown rather than verified Gemini AI output.'
};

export function resolveAiProvenance(payload) {
    if (!payload || typeof payload !== 'object') {
        return 'unknown';
    }
    if (payload.isFallback === true || payload.aiStatus === 'fallback') {
        return 'fallback';
    }
    if (payload.aiStatus === 'unknown' || (payload.isFallback === null && payload.aiStatus !== 'ai')) {
        return 'unknown';
    }
    if (payload.isFallback === false || payload.aiStatus === 'ai') {
        return 'ai';
    }
    return 'unknown';
}

export function isFallbackResult(payload) {
    return resolveAiProvenance(payload) === 'fallback';
}

export function isUnknownProvenance(payload) {
    return resolveAiProvenance(payload) === 'unknown';
}

export function getFallbackNoticeContent(feature = 'default') {
    return FALLBACK_MESSAGES[feature] || FALLBACK_MESSAGES.default;
}

export function getUnknownProvenanceContent() {
    return UNKNOWN_PROVENANCE_NOTICE;
}

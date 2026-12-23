import React from 'react';
import {
    getFallbackNoticeContent,
    getUnknownProvenanceContent,
    resolveAiProvenance
} from '../features/interview/utils/aiFallbackDisplay';

const FallbackNotice = ({ data, feature = 'default', showUnknown = false, className = '' }) => {
    const provenance = resolveAiProvenance(data);
    if (provenance === 'ai') {
        return null;
    }
    if (provenance === 'unknown' && !showUnknown) {
        return null;
    }

    const isFallback = provenance === 'fallback';
    const { title, message } = isFallback
        ? getFallbackNoticeContent(feature)
        : getUnknownProvenanceContent();

    return (
        <div
            className={`${isFallback ? 'ai-fallback-notice' : 'ai-unknown-provenance-notice'} ${className}`.trim()}
            role="status"
            aria-live="polite"
            style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '0.625rem',
                padding: '0.75rem 1rem',
                marginBottom: '1rem',
                borderRadius: '8px',
                background: isFallback ? 'rgba(210, 153, 34, 0.14)' : 'rgba(130, 136, 148, 0.12)',
                border: isFallback ? '1px solid rgba(180, 120, 15, 0.48)' : '1px solid rgba(130, 136, 148, 0.35)',
                color: 'inherit',
                fontSize: '0.875rem',
                lineHeight: 1.5
            }}
        >
            <span aria-hidden="true" style={{ fontSize: '1rem', lineHeight: 1.3 }}>ℹ️</span>
            <div>
                <strong style={{ display: 'block', marginBottom: '0.15rem' }}>{title}</strong>
                <span>{message}</span>
            </div>
        </div>
    );
};

export default FallbackNotice;

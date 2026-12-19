import React from 'react';
import { useCurrentFrame, interpolate } from 'remotion';

export const RemotionHeroComposition = () => {
    const frame = useCurrentFrame();

    // Loop cycle: 300 frames (10 seconds @ 30fps)
    // 0-75: Voice Studio
    // 75-150: STAR Method Teleprompter
    // 150-225: Salary Negotiation War Room
    // 225-300: Code & Architecture Auditor

    const cycle = frame % 300;
    const stage = Math.floor(cycle / 75); // 0, 1, 2, 3
    const stageFrame = cycle % 75;

    // Smooth stage opacity transition
    const fadeIn = interpolate(stageFrame, [0, 8], [0, 1], { extrapolateRight: 'clamp' });
    const fadeOut = interpolate(stageFrame, [67, 75], [1, 0], { extrapolateLeft: 'clamp' });
    const stageOpacity = Math.min(fadeIn, fadeOut);

    // Audio bar heights for stage 0
    const waveHeights = [24, 48, 64, 32, 56, 80, 42, 60, 36, 70, 50, 30].map((base, idx) => {
        const offset = Math.sin((frame * 0.25) + idx) * 20;
        return Math.max(12, Math.min(85, base + offset));
    });

    // Score spring for stage 1
    const starScore = Math.floor(interpolate(stageFrame, [5, 45], [45, 94], { extrapolateRight: 'clamp' }));

    // Salary counter for stage 2
    const salaryVal = Math.floor(interpolate(stageFrame, [5, 45], [155000, 224500], { extrapolateRight: 'clamp' }));

    // Audit progress for stage 3
    const auditWidth = Math.min(100, Math.floor(interpolate(stageFrame, [5, 45], [20, 96], { extrapolateRight: 'clamp' })));

    return (
        <div style={{
            width: '100%',
            height: '100%',
            backgroundColor: '#161615',
            color: '#F3F0E8',
            fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif",
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: '24px 28px',
            boxSizing: 'border-box',
            borderRadius: '4px',
            border: '1px solid #2A2A28',
            boxShadow: '0 8px 30px rgba(0, 0, 0, 0.45)',
            position: 'relative',
            overflow: 'hidden'
        }}>
            {/* Top Architectural Titlebar */}
            <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                borderBottom: '1px solid #2A2A28',
                paddingBottom: '12px'
            }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '9px', height: '9px', borderRadius: '50%', background: '#E85D36' }} />
                    <div style={{ width: '9px', height: '9px', borderRadius: '50%', background: '#F59E0B' }} />
                    <div style={{ width: '9px', height: '9px', borderRadius: '50%', background: '#22C55E' }} />
                    <span style={{ marginLeft: '8px', fontSize: '11px', fontFamily: "'JetBrains Mono', monospace", color: '#9E9B91', fontWeight: 600, letterSpacing: '0.04em' }}>
                        CAREER PREP // LIVE ENGINE TELEMETRY
                    </span>
                </div>

                {/* Live Stage Badge */}
                <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '3px 8px',
                    borderRadius: '2px',
                    background: 'rgba(232, 93, 54, 0.12)',
                    border: '1px solid #E85D36',
                    fontSize: '11px',
                    fontFamily: "'JetBrains Mono', monospace",
                    fontWeight: 700,
                    color: '#E85D36',
                    letterSpacing: '0.05em'
                }}>
                    <span>ENGINE {stage + 1}/4: {
                        stage === 0 ? 'VOICE INTERVIEW' :
                            stage === 1 ? 'STAR TELEPROMPTER' :
                                stage === 2 ? 'SALARY WAR ROOM' : 'CODE AUDITOR'
                    }</span>
                </div>
            </div>

            {/* Dynamic Stage Canvas Content */}
            <div style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                opacity: stageOpacity,
                padding: '12px 0'
            }}>
                {/* STAGE 0: AI Voice Mock Interviewer */}
                {stage === 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div>
                                <span style={{ fontSize: '11px', fontFamily: "'JetBrains Mono', monospace", textTransform: 'uppercase', color: '#E85D36', fontWeight: 700, letterSpacing: '0.06em' }}>
                                    Persona: Senior Technical Interviewer
                                </span>
                                <h3 style={{ margin: '4px 0 0', fontSize: '17px', fontWeight: 700, color: '#F3F0E8' }}>
                                    "Explain how your system avoids data corruption during split-brain."
                                </h3>
                            </div>
                            <div style={{
                                padding: '4px 10px',
                                borderRadius: '2px',
                                background: 'rgba(232, 93, 54, 0.12)',
                                border: '1px solid #E85D36',
                                color: '#E85D36',
                                fontSize: '11px',
                                fontFamily: "'JetBrains Mono', monospace",
                                fontWeight: 700
                            }}>
                                🎙️ REC • 138 WPM
                            </div>
                        </div>

                        {/* Live Audio Waveform (Signal Orange bars) */}
                        <div style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '8px',
                            height: '86px',
                            background: '#1A1A18',
                            borderRadius: '2px',
                            border: '1px solid #2A2A28'
                        }}>
                            {waveHeights.map((h, i) => (
                                <div key={i} style={{
                                    width: '6px',
                                    height: `${h}px`,
                                    borderRadius: '1px',
                                    background: '#E85D36'
                                }} />
                            ))}
                        </div>

                        <div style={{ display: 'flex', gap: '12px', fontSize: '11px', fontFamily: "'JetBrains Mono', monospace", color: '#9E9B91' }}>
                            <span style={{ color: '#22C55E' }}>✓ 0 Crutch Words Detected</span>
                            <span>•</span>
                            <span style={{ color: '#F3F0E8' }}>Gemini Speech Feedback: 92% Confidence</span>
                        </div>
                    </div>
                )}

                {/* STAGE 1: STAR Method Teleprompter & Grader */}
                {stage === 1 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div>
                                <span style={{ fontSize: '11px', fontFamily: "'JetBrains Mono', monospace", textTransform: 'uppercase', color: '#E85D36', fontWeight: 700, letterSpacing: '0.06em' }}>
                                    Behavioral Response Analyzer
                                </span>
                                <h3 style={{ margin: '4px 0 0', fontSize: '17px', fontWeight: 700, color: '#F3F0E8' }}>
                                    Google XYZ Formula Transformation
                                </h3>
                            </div>
                            <div style={{
                                width: '52px',
                                height: '52px',
                                borderRadius: '2px',
                                border: '2px solid #E85D36',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                background: '#1A1A18'
                            }}>
                                <span style={{ fontSize: '17px', fontWeight: 800, color: '#F3F0E8', lineHeight: 1 }}>{starScore}</span>
                                <span style={{ fontSize: '9px', color: '#9E9B91', fontFamily: "'JetBrains Mono', monospace" }}>/ 100</span>
                            </div>
                        </div>

                        <div style={{
                            padding: '10px 14px',
                            borderRadius: '2px',
                            background: '#1A1A18',
                            border: '1px solid #2A2A28',
                            fontSize: '13px',
                            lineHeight: 1.5,
                            color: '#D1CEBE'
                        }}>
                            <div style={{ color: '#9E9B91', fontSize: '10px', fontFamily: "'JetBrains Mono', monospace", marginBottom: '3px' }}>Raw Draft → Quantified Impact:</div>
                            <span style={{ color: '#22C55E', fontWeight: 600 }}>"Accomplished 42% latency cut</span> as measured by <span style={{ color: '#E85D36', fontWeight: 600 }}>p99 Grafana telemetry</span>, by redesigning the Redis cache invalidation layer."
                        </div>

                        <div style={{ display: 'flex', gap: '6px' }}>
                            {['Situation: OK', 'Task: OK', 'Action: OK', 'Result: Quantified'].map((s, i) => (
                                <span key={i} style={{
                                    fontSize: '10px',
                                    fontFamily: "'JetBrains Mono', monospace",
                                    padding: '2px 6px',
                                    borderRadius: '2px',
                                    background: 'rgba(34, 197, 94, 0.1)',
                                    color: '#22C55E',
                                    border: '1px solid #22C55E'
                                }}>{s}</span>
                            ))}
                        </div>
                    </div>
                )}

                {/* STAGE 2: Salary Negotiation War Room */}
                {stage === 2 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div>
                                <span style={{ fontSize: '11px', fontFamily: "'JetBrains Mono', monospace", textTransform: 'uppercase', color: '#F59E0B', fontWeight: 700, letterSpacing: '0.06em' }}>
                                    Recruiter Counter-Offer Simulator
                                </span>
                                <h3 style={{ margin: '4px 0 0', fontSize: '17px', fontWeight: 700, color: '#F3F0E8' }}>
                                    SF Bay Area • Senior Full Stack Band
                                </h3>
                            </div>
                            <div style={{
                                padding: '5px 12px',
                                borderRadius: '2px',
                                background: '#1A1A18',
                                border: '1px solid #2A2A28',
                                textAlign: 'right'
                            }}>
                                <div style={{ fontSize: '9px', fontFamily: "'JetBrains Mono', monospace", color: '#F59E0B', textTransform: 'uppercase', fontWeight: 700 }}>Total Comp</div>
                                <div style={{ fontSize: '16px', fontWeight: 800, color: '#F3F0E8', fontFamily: "'JetBrains Mono', monospace" }}>${salaryVal.toLocaleString()}</div>
                            </div>
                        </div>

                        <div style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(4, 1fr)',
                            gap: '6px',
                            background: '#1A1A18',
                            padding: '10px',
                            borderRadius: '2px',
                            border: '1px solid #2A2A28'
                        }}>
                            <div>
                                <div style={{ fontSize: '9px', fontFamily: "'JetBrains Mono', monospace", color: '#9E9B91' }}>P25 MIN</div>
                                <div style={{ fontSize: '12px', fontWeight: 700, color: '#F3F0E8', fontFamily: "'JetBrains Mono', monospace" }}>$172,000</div>
                            </div>
                            <div>
                                <div style={{ fontSize: '9px', fontFamily: "'JetBrains Mono', monospace", color: '#9E9B91' }}>P50 MEDIAN</div>
                                <div style={{ fontSize: '12px', fontWeight: 700, color: '#F3F0E8', fontFamily: "'JetBrains Mono', monospace" }}>$205,000</div>
                            </div>
                            <div>
                                <div style={{ fontSize: '9px', fontFamily: "'JetBrains Mono', monospace", color: '#22C55E' }}>TARGET (P75)</div>
                                <div style={{ fontSize: '12px', fontWeight: 800, color: '#22C55E', fontFamily: "'JetBrains Mono', monospace" }}>$225,000</div>
                            </div>
                            <div>
                                <div style={{ fontSize: '9px', fontFamily: "'JetBrains Mono', monospace", color: '#9E9B91' }}>P90 TOP</div>
                                <div style={{ fontSize: '12px', fontWeight: 700, color: '#F3F0E8', fontFamily: "'JetBrains Mono', monospace" }}>$255,000</div>
                            </div>
                        </div>

                        <div style={{ fontSize: '12px', color: '#D1CEBE', display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ padding: '2px 5px', borderRadius: '2px', background: '#22C55E', color: '#171717', fontSize: '9px', fontWeight: 700, fontFamily: "'JetBrains Mono', monospace" }}>RECRUITER MOOD</span>
                            <span>"We have leeway on signing bonus; let's bridge the $15k delta."</span>
                        </div>
                    </div>
                )}

                {/* STAGE 3: Code & Architecture Auditor */}
                {stage === 3 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div>
                                <span style={{ fontSize: '11px', fontFamily: "'JetBrains Mono', monospace", textTransform: 'uppercase', color: '#E85D36', fontWeight: 700, letterSpacing: '0.06em' }}>
                                    Staff Architecture Scrutiny
                                </span>
                                <h3 style={{ margin: '4px 0 0', fontSize: '17px', fontWeight: 700, color: '#F3F0E8' }}>
                                    Distributed Rate Limiter Audit
                                </h3>
                            </div>
                            <div style={{
                                padding: '4px 10px',
                                borderRadius: '2px',
                                background: '#1A1A18',
                                border: '1px solid #2A2A28',
                                color: '#22C55E',
                                fontSize: '11px',
                                fontFamily: "'JetBrains Mono', monospace",
                                fontWeight: 700
                            }}>
                                88/100 PRODUCTION READY
                            </div>
                        </div>

                        <div style={{
                            padding: '10px 12px',
                            background: '#1A1A18',
                            borderRadius: '2px',
                            border: '1px solid #2A2A28',
                            fontFamily: "'JetBrains Mono', monospace",
                            fontSize: '11px',
                            color: '#22C55E'
                        }}>
                            <div>⚡ Auditing non-atomic Redis incr + expire pipeline...</div>
                            <div style={{ color: '#EF4444', marginTop: '3px' }}>⚠️ Flag: Transient split-brain leak under worker crash</div>
                            <div style={{ color: '#F3F0E8', marginTop: '3px' }}>✓ Defense Script: Lua script transactional encapsulation generated</div>
                        </div>

                        {/* Progress Bar */}
                        <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', fontFamily: "'JetBrains Mono', monospace", color: '#9E9B91', marginBottom: '3px' }}>
                                <span>Concurrency & Observability Audit</span>
                                <span>{auditWidth}%</span>
                            </div>
                            <div style={{ width: '100%', height: '4px', borderRadius: '1px', background: '#242422' }}>
                                <div style={{
                                    width: `${auditWidth}%`,
                                    height: '100%',
                                    borderRadius: '1px',
                                    background: '#E85D36'
                                }} />
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {/* Bottom Timeline Indicator */}
            <div style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                gap: '8px',
                borderTop: '1px solid #2A2A28',
                paddingTop: '10px'
            }}>
                {['Voice Studio', 'STAR Grader', 'Salary War Room', 'Code Auditor'].map((label, idx) => {
                    const isActive = stage === idx;
                    return (
                        <div key={idx} style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '3px'
                        }}>
                            <div style={{
                                height: '2px',
                                borderRadius: '1px',
                                background: isActive ? '#E85D36' : '#2A2A28'
                            }} />
                            <span style={{
                                fontSize: '10px',
                                fontFamily: "'JetBrains Mono', monospace",
                                color: isActive ? '#F3F0E8' : '#9E9B91',
                                fontWeight: isActive ? 700 : 500
                            }}>
                                {label}
                            </span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default React.memo(RemotionHeroComposition);

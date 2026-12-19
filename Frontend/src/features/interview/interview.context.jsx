import { useState, useEffect, useCallback, useContext, useRef } from "react";
import InterviewContext from "./InterviewContext";
import AuthContext from "../auth/AuthContext";

export const InterviewProvider = ({ children }) => {
    const [isGenerating, setIsGenerating] = useState(false);
    const [isFetchingReports, setIsFetchingReports] = useState(false);
    const [isFetchingReport, setIsFetchingReport] = useState(false);
    const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
    const [report, setReport] = useState(null);
    const [reports, setReports] = useState([]);
    const [error, setError] = useState(null);

    const authCtx = useContext(AuthContext);
    const currentUserId = authCtx?.user?._id || authCtx?.user?.id || null;
    const [trackedUserId, setTrackedUserId] = useState(currentUserId);
    const [sessionEpoch, setSessionEpoch] = useState(1);

    const sessionEpochRef = useRef(sessionEpoch);
    const currentUserIdRef = useRef(currentUserId);

    const clearInterviewState = useCallback(() => {
        sessionEpochRef.current += 1;
        setSessionEpoch(prev => prev + 1);
        setReport(null);
        setReports([]);
        setError(null);
        setIsGenerating(false);
        setIsFetchingReports(false);
        setIsFetchingReport(false);
        setIsDownloadingPdf(false);
    }, []);

    // Purge previous candidate's interview state immediately on logout or account switch
    if (currentUserId !== trackedUserId) {
        setTrackedUserId(currentUserId);
        if (!currentUserId || trackedUserId) {
            setSessionEpoch(prev => prev + 1);
            setReport(null);
            setReports([]);
            setError(null);
            setIsGenerating(false);
            setIsFetchingReports(false);
            setIsFetchingReport(false);
            setIsDownloadingPdf(false);
        }
    }

    useEffect(() => {
        sessionEpochRef.current = Math.max(sessionEpochRef.current, sessionEpoch);
        currentUserIdRef.current = currentUserId;
    }, [sessionEpoch, currentUserId]);

    useEffect(() => {
        const handleAuthReset = () => clearInterviewState();
        window.addEventListener('careerai:auth-reset', handleAuthReset);
        return () => window.removeEventListener('careerai:auth-reset', handleAuthReset);
    }, [clearInterviewState]);

    const getSessionContext = useCallback(() => ({
        epoch: Math.max(sessionEpochRef.current, sessionEpoch),
        userId: currentUserId
    }), [sessionEpoch, currentUserId]);

    const isSessionActive = useCallback((captured) => {
        if (!captured) return false;
        return (
            captured.epoch === sessionEpochRef.current &&
            captured.userId !== null &&
            captured.userId === currentUserIdRef.current
        );
    }, []);

    // Composite loading for backwards compatibility
    const loading = isGenerating || isFetchingReport;

    return (
        <InterviewContext.Provider value={{
            loading,
            isGenerating,
            setIsGenerating,
            isFetchingReports,
            setIsFetchingReports,
            isFetchingReport,
            setIsFetchingReport,
            isDownloadingPdf,
            setIsDownloadingPdf,
            report,
            setReport,
            reports,
            setReports,
            error,
            setError,
            clearInterviewState,
            getSessionContext,
            isSessionActive
        }}>
            {children}
        </InterviewContext.Provider>
    );
};

import { getAllInterviewReports, generateInterviewReport, getInterviewReportById, generateResumePdf, deleteInterviewReport, getAtsResumeData } from "../services/interview.api"
import { useContext, useCallback } from "react"
import { InterviewContext } from "../InterviewContext"
import { useParams } from "react-router"
import { API_URL } from "../../../config.js"

export const useInterview = () => {
    const context = useContext(InterviewContext)
    const { interviewId } = useParams()

    if (!context) {
        throw new Error("useInterview must be used within an InterviewProvider")
    }

    const {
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
        getSessionContext,
        isSessionActive
    } = context

    const generateReport = async ({ jobDescription, selfDescription, resumeFile }) => {
        const sessionSnapshot = getSessionContext ? getSessionContext() : null
        setIsGenerating(true)
        setError(null)
        let response = null
        try {
            response = await generateInterviewReport({ jobDescription, selfDescription, resumeFile })
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return null
            }
            if (response && response.interviewReport) {
                setReport(response.interviewReport)
                // Prepend to reports list if loaded
                setReports(prev => [response.interviewReport, ...prev.filter(r => r._id !== response.interviewReport._id)])
            }
        } catch (err) {
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return null
            }
            console.error("Failed to generate report:", err)
            const msg = err.response?.data?.message || err.message || "Failed to generate interview report"
            setError(msg)
            throw new Error(msg)
        } finally {
            if (!isSessionActive || isSessionActive(sessionSnapshot)) {
                setIsGenerating(false)
            }
        }

        return response?.interviewReport
    }

    const getReportById = useCallback(async (id) => {
        const targetId = id || interviewId
        if (!targetId) return null
        const sessionSnapshot = getSessionContext ? getSessionContext() : null
        setIsFetchingReport(true)
        setError(null)
        let response = null
        try {
            response = await getInterviewReportById(targetId)
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return null
            }
            if (response && response.interviewReport) {
                setReport(response.interviewReport)
            }
        } catch (err) {
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return null
            }
            console.error("Failed to fetch report by ID:", err)
            setError(err.response?.data?.message || "Failed to fetch interview report")
            setReport(null)
        } finally {
            if (!isSessionActive || isSessionActive(sessionSnapshot)) {
                setIsFetchingReport(false)
            }
        }
        return response?.interviewReport
    }, [interviewId, setIsFetchingReport, setError, setReport, getSessionContext, isSessionActive])

    const getReports = useCallback(async () => {
        const sessionSnapshot = getSessionContext ? getSessionContext() : null
        setIsFetchingReports(true)
        setError(null)
        let response = null
        try {
            response = await getAllInterviewReports()
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return null
            }
            if (response && response.interviewReports) {
                setReports(response.interviewReports)
            }
        } catch (err) {
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return null
            }
            console.error("Failed to fetch all reports:", err)
            setError(err.response?.data?.message || "Failed to fetch interview reports")
        } finally {
            if (!isSessionActive || isSessionActive(sessionSnapshot)) {
                setIsFetchingReports(false)
            }
        }

        return response?.interviewReports
    }, [setIsFetchingReports, setError, setReports, getSessionContext, isSessionActive])

    const deleteReport = async (id) => {
        const sessionSnapshot = getSessionContext ? getSessionContext() : null
        try {
            await deleteInterviewReport(id)
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return
            }
            setReports(prev => prev.filter(r => r._id !== id))
            if (report && report._id === id) {
                setReport(null)
            }
        } catch (err) {
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return
            }
            console.error("Failed to delete report:", err)
            const msg = err.response?.data?.message || "Failed to delete report"
            setError(msg)
            throw new Error(msg)
        }
    }

    const getResumePdfUrl = (interviewReportId, inline = false) => {
        const id = interviewReportId || interviewId;
        if (!id) return "#";
        const baseUrl = API_URL;
        return `${baseUrl}/api/interview/resume/pdf/${id}${inline ? '?view=inline' : ''}`;
    };

    const getResumePdf = async (interviewReportId, filename) => {
        const id = interviewReportId || interviewId;
        if (!id) {
            setError("Missing interview ID for resume download");
            return;
        }
        if (isDownloadingPdf) return;
        const sessionSnapshot = getSessionContext ? getSessionContext() : null;
        setIsDownloadingPdf(true);
        setError(null);
        try {
            const data = await generateResumePdf({ interviewReportId: id });
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return;
            }
            const blob = new Blob([data], { type: "application/pdf" });
            const blobUrl = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = blobUrl;
            link.download = filename || `Resume_${id}.pdf`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
        } catch (err) {
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return;
            }
            console.error("Failed to download resume PDF:", err);
            setError("Failed to download resume PDF. Please try again.");
        } finally {
            if (!isSessionActive || isSessionActive(sessionSnapshot)) {
                setIsDownloadingPdf(false);
            }
        }
    };

    const previewResumePdf = async (interviewReportId) => {
        const id = interviewReportId || interviewId;
        if (!id) return;
        const sessionSnapshot = getSessionContext ? getSessionContext() : null;
        setIsDownloadingPdf(true);
        setError(null);
        try {
            const data = await generateResumePdf({ interviewReportId: id });
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return;
            }
            const blob = new Blob([data], { type: "application/pdf" });
            const blobUrl = URL.createObjectURL(blob);
            window.open(blobUrl, "_blank");
            setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
        } catch (err) {
            if (isSessionActive && !isSessionActive(sessionSnapshot)) {
                return;
            }
            console.error("Failed to preview resume PDF:", err);
            setError("Failed to preview resume PDF");
        } finally {
            if (!isSessionActive || isSessionActive(sessionSnapshot)) {
                setIsDownloadingPdf(false);
            }
        }
    };

    const fetchAtsResumeData = async (interviewReportId) => {
        const id = interviewReportId || interviewId;
        if (!id) return null;
        const sessionSnapshot = getSessionContext ? getSessionContext() : null;
        const data = await getAtsResumeData(id);
        if (isSessionActive && !isSessionActive(sessionSnapshot)) {
            return { __staleSession: true };
        }
        return data;
    };

    return {
        loading,
        isGenerating,
        isFetchingReports,
        isFetchingReport,
        isDownloadingPdf,
        report,
        reports,
        error,
        generateReport,
        getReportById,
        getReports,
        deleteReport,
        getResumePdf,
        previewResumePdf,
        getResumePdfUrl,
        fetchAtsResumeData,
        getSessionContext,
        isSessionActive,
        setError,
        setReport
    };
}

import axios from "axios";
import { API_URL } from "../config";

/**
 * Global Axios API Client for CareerAI Browser Workstations
 * Authenticates strictly via HttpOnly cookies (withCredentials: true)
 * Transmits X-Requested-With header to satisfy CSRF defense-in-depth policy
 */
export const api = axios.create({
    baseURL: API_URL,
    withCredentials: true,
    headers: {
        'X-Requested-With': 'XMLHttpRequest'
    }
});

export default api;

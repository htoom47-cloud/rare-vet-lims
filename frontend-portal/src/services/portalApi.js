import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL || '/api';

const portalApi = axios.create({
  baseURL: `${API_URL}/portal`,
  headers: { 'Content-Type': 'application/json' },
});

portalApi.interceptors.request.use((config) => {
  const token = localStorage.getItem('portalAccessToken');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

portalApi.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && !error.config?.url?.includes('/auth/')) {
      localStorage.removeItem('portalAccessToken');
      if (!window.location.pathname.startsWith('/login')) {
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

export const portalAuthAPI = {
  requestOtp: (mobile) => portalApi.post('/auth/request-otp', { mobile }),
  verifyOtp: (mobile, otp) => portalApi.post('/auth/verify-otp', { mobile, otp }),
  me: () => portalApi.get('/me'),
};

export const portalDashboardAPI = {
  get: () => portalApi.get('/dashboard'),
};

export const portalSearchAPI = {
  search: (q) => portalApi.get('/search', { params: { q } }),
};

export const portalDocumentsAPI = {
  list: (params) => portalApi.get('/documents', { params }),
  openBrucellaList: async (panel) => {
    const token = localStorage.getItem('portalAccessToken');
    const qs = panel ? `?panel=${encodeURIComponent(panel)}` : '';
    const response = await fetch(`${API_URL}/portal/brucella-list/pdf${qs}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) {
      const err = new Error('List PDF not found');
      err.response = { status: response.status };
      throw err;
    }
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const opened = window.open(objectUrl, '_blank');
    if (!opened) {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = panel === 'elisa' ? 'brucella-elisa-list.pdf' : 'brucella-list.pdf';
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
  },
};

export const portalAnimalsAPI = {
  list: () => portalApi.get('/animals'),
  dashboard: (animalId) => portalApi.get(`/animals/${animalId}/dashboard`),
  trends: (animalId, parameterCode, limit) => portalApi.get(
    `/animals/${animalId}/trends/${encodeURIComponent(parameterCode)}`,
    { params: { limit } }
  ),
  compare: (animalId, reportIds) => portalApi.get(`/animals/${animalId}/compare`, {
    params: { reportIds: reportIds.join(',') },
  }),
};

export const portalReportsAPI = {
  list: (params) => portalApi.get('/reports', { params }),
  getPreview: (id) => portalApi.get(`/reports/${id}/preview`, { params: { _: Date.now() } }),
  getReportHtml: async (id) => {
    const token = localStorage.getItem('portalAccessToken');
    const response = await fetch(`${API_URL}/portal/reports/${id}/html`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) {
      const err = new Error('HTML preview failed');
      err.response = { status: response.status };
      throw err;
    }
    return response.text();
  },
  openPdf: async (pdfUrl) => {
    const filename = pdfUrl?.split('/').pop();
    if (!filename) throw new Error('Missing report file');

    const token = localStorage.getItem('portalAccessToken');
    const response = await fetch(`${API_URL}/portal/reports/download/${encodeURIComponent(filename)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });

    if (!response.ok) {
      const err = new Error('Report PDF not found');
      err.response = { status: response.status };
      throw err;
    }

    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const opened = window.open(objectUrl, '_blank');
    if (!opened) {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  },
};

export const portalBreederAPI = {
  dashboard: () => portalApi.get('/breeder/dashboard'),
  species: () => portalApi.get('/breeder/species'),
  listAnimals: () => portalApi.get('/breeder/animals'),
  getAnimal: (id) => portalApi.get(`/breeder/animals/${id}`),
  createAnimal: (body) => portalApi.post('/breeder/animals', body),
  updateAnimal: (id, body) => portalApi.put(`/breeder/animals/${id}`, body),
  deactivateAnimal: (id) => portalApi.delete(`/breeder/animals/${id}`),
  photoBlob: async (id) => {
    const token = localStorage.getItem('portalAccessToken');
    const response = await fetch(`${API_URL}/portal/breeder/animals/${id}/photo`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) throw new Error('Photo not found');
    return response.blob();
  },
  uploadPhoto: async (id, file) => {
    const form = new FormData();
    form.append('image', file, file?.name || 'photo.jpg');
    const token = localStorage.getItem('portalAccessToken');
    const response = await fetch(`${API_URL}/portal/breeder/animals/${id}/photo`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data?.error?.message || 'Upload failed');
      error.response = { status: response.status, data };
      throw error;
    }
    return data;
  },
  addVaccination: (animalId, body) => portalApi.post(`/breeder/animals/${animalId}/vaccinations`, body),
  updateVaccination: (id, body) => portalApi.put(`/breeder/vaccinations/${id}`, body),
  removeVaccination: (id) => portalApi.delete(`/breeder/vaccinations/${id}`),
  addBreeding: (animalId, body) => portalApi.post(`/breeder/animals/${animalId}/breeding`, body),
  updateBreeding: (id, body) => portalApi.put(`/breeder/breeding/${id}`, body),
  removeBreeding: (id) => portalApi.delete(`/breeder/breeding/${id}`),
  addBirth: (animalId, body) => portalApi.post(`/breeder/animals/${animalId}/births`, body),
  updateBirth: (id, body) => portalApi.put(`/breeder/births/${id}`, body),
  removeBirth: (id) => portalApi.delete(`/breeder/births/${id}`),
  addNote: (animalId, body) => portalApi.post(`/breeder/animals/${animalId}/notes`, body),
  removeNote: (id) => portalApi.delete(`/breeder/notes/${id}`),
  listShares: () => portalApi.get('/breeder/shares'),
  addShare: (body) => portalApi.post('/breeder/shares', body),
  removeShare: (id) => portalApi.delete(`/breeder/shares/${id}`),
};

/** RareVet AI Client (feature-flagged; 403 until RAREVET_AI_CLIENT_ENABLED). */
export const portalAiAPI = {
  status: () => portalApi.get('/ai/status'),
  explainReport: (reportId, data) => portalApi.post(`/ai/reports/${reportId}/explain`, data || {}, { timeout: 120000 }),
  conversations: () => portalApi.get('/ai/conversations'),
  createConversation: (data) => portalApi.post('/ai/conversations', data || {}),
  getConversation: (id) => portalApi.get(`/ai/conversations/${id}`),
  sendMessage: (id, data) => portalApi.post(`/ai/conversations/${id}/messages`, data || {}, { timeout: 120000 }),
  prices: () => portalApi.get('/ai/prices'),
};

export const portalInvoicesAPI = {
  list: (params) => portalApi.get('/invoices', { params }),
  openStatement: async () => {
    const token = localStorage.getItem('portalAccessToken');
    const response = await fetch(`${API_URL}/portal/statement.pdf?inline=1`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) throw new Error('Statement PDF not found');
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const opened = window.open(objectUrl, '_blank');
    if (!opened) {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = 'customer-statement.pdf';
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  },
  openPdf: async (id) => {
    const token = localStorage.getItem('portalAccessToken');
    const response = await fetch(`${API_URL}/portal/invoices/${id}/pdf`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!response.ok) throw new Error('Invoice PDF not found');
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const opened = window.open(objectUrl, '_blank');
    if (!opened) {
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = `invoice-${id}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  },
};

export default portalApi;

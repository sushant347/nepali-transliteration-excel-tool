import axios from "axios";

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000",
  timeout: 10000,
});

function extractFileName(contentDisposition, fallbackName = "nepali_translations.xlsx") {
  if (!contentDisposition) {
    return fallbackName;
  }

  const match = contentDisposition.match(/filename="?([^";]+)"?/i);
  if (!match || !match[1]) {
    return fallbackName;
  }

  return match[1];
}

export async function transliterateText(text) {
  const response = await api.get("/api/transliterate/", {
    params: { text },
  });

  return response.data;
}

export async function translateEnglishText(text) {
  const response = await api.get("/api/translate/", {
    params: { text },
  });

  return response.data;
}

export async function exportTranslations(payload) {
  const response = await api.post(
    "/api/export-excel/",
    payload,
    { responseType: "blob" }
  );

  return {
    blob: response.data,
    fileName: extractFileName(response.headers["content-disposition"], "nepali_translations.xlsx"),
  };
}

export async function importExcel(file) {
  const formData = new FormData();
  formData.append("file", file);
  const response = await api.post("/api/import-excel/", formData);
  return response.data;
}

export async function exportWord(payload) {
  const response = await api.post(
    "/api/export-word/",
    payload,
    { responseType: "blob" }
  );

  return {
    blob: response.data,
    fileName: extractFileName(response.headers["content-disposition"], "nepali_translations.docx"),
  };
}

export async function exportWordDoc(payload) {
  const response = await api.post(
    "/api/export-word-doc/",
    payload,
    { responseType: "blob" }
  );

  return {
    blob: response.data,
    fileName: extractFileName(response.headers["content-disposition"], "nepali_translations.docx"),
  };
}

export async function importWordDoc(file) {
  const formData = new FormData();
  formData.append("file", file);
  const response = await api.post(
    "/api/import-word/",
    formData,
    { headers: { "Content-Type": "multipart/form-data" } }
  );

  return response.data;
}

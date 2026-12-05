import axios from "axios";

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000",
  timeout: 10000,
});

async function getApiErrorMessage(error, fallback) {
  const responseData = error?.response?.data;
  if (typeof responseData?.detail === "string" && responseData.detail) {
    return responseData.detail;
  }

  if (typeof Blob !== "undefined" && responseData instanceof Blob) {
    try {
      const body = JSON.parse(await responseData.text());
      if (typeof body.detail === "string" && body.detail) {
        return body.detail;
      }
    } catch {
      // Fall through when the response is not a JSON error document.
    }
  }

  if (typeof responseData === "string" && responseData) {
    return responseData;
  }

  return error?.message || fallback;
}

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
  let response;
  try {
    response = await api.post(
      "/api/export-excel/",
      payload,
      { responseType: "blob" }
    );
  } catch (error) {
    throw new Error(await getApiErrorMessage(
      error,
      "The workbook could not be exported. Check the backend connection and try again.",
    ));
  }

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
  let response;
  try {
    response = await api.post(
      "/api/export-word-doc/",
      payload,
      { responseType: "blob" }
    );
  } catch (error) {
    throw new Error(await getApiErrorMessage(
      error,
      "The document could not be exported. Check the backend connection and try again.",
    ));
  }

  return {
    blob: response.data,
    fileName: extractFileName(response.headers["content-disposition"], "nepali_translations.docx"),
  };
}

export async function importWordDoc(file) {
  const formData = new FormData();
  formData.append("file", file);

  let response;
  try {
    response = await api.post(
      "/api/import-word/",
      formData,
      { headers: { "Content-Type": "multipart/form-data" } }
    );
  } catch (error) {
    throw new Error(await getApiErrorMessage(
      error,
      "The document could not be imported. Check the .docx file and backend connection.",
    ));
  }

  return response.data;
}

# 🌐 Nepali Transliteration & Excel Export Tool

A full-stack web application that converts **Romanized Nepali text (e.g., "namaste") into Nepali Unicode (नमस्ते)** with real-time suggestions and allows exporting results directly to Excel.

---

## 🚀 Project Overview

This project solves a real-world problem:
Typing Nepali in Unicode is difficult for many users. This tool provides a **Google Input Tools–like experience** with additional features like **Excel export**, making it useful for students, professionals, and data entry tasks.

---

## ✨ Features

* 🔤 **Roman → Nepali Transliteration**
* ⚡ **Real-time Suggestions Dropdown**
* 🖱️ **Click-to-Select Word Replacement**
* 📊 **Export Results to Excel (.xlsx)**
* 🧠 **Smart Word Suggestions (extendable with ML)**
* 🎯 Clean and modern UI (inspired by Google Input Tools)

---

## 🏗️ Tech Stack

### Frontend

* React.js
* Tailwind CSS
* Axios

### Backend

* Django
* Django REST Framework

### Libraries

* indic-transliteration (for Roman → Devanagari)
* pandas (for Excel export)

---

## 📁 Project Structure

```
nepali-translator/
│
├── backend/
│   ├── api/
│   │   ├── views.py
│   │   ├── urls.py
│   │   └── utils.py
│   ├── manage.py
│
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   │   └── Translator.jsx
│   │   ├── App.js
│   │   └── index.js
│
└── README.md
```

---

## ⚙️ Installation & Setup

### 1️⃣ Clone the Repository

```bash
git clone https://github.com/your-username/nepali-translator.git
cd nepali-translator
```

---

### 2️⃣ Backend Setup (Django)

```bash
cd backend
python -m venv venv
source venv/bin/activate   # (Linux/Mac)
venv\Scripts\activate      # (Windows)

pip install django djangorestframework pandas indic-transliteration
```

#### Run Server

```bash
python manage.py runserver
```

---

### 3️⃣ Frontend Setup (React)

```bash
cd frontend
npm install
npm start
```

---

## 🔧 Core Implementation

### 🔹 Transliteration Logic (Backend)

```python
from indic_transliteration import sanscript
from indic_transliteration.sanscript import transliterate

def roman_to_nepali(text):
    return transliterate(text, sanscript.ITRANS, sanscript.DEVANAGARI)
```

---

### 🔹 API Endpoint

```python
from rest_framework.decorators import api_view
from rest_framework.response import Response

@api_view(['GET'])
def transliterate_text(request):
    text = request.GET.get('text')
    result = roman_to_nepali(text)
    return Response({"result": result})
```

---

### 🔹 React Suggestion UI (Concept)

```javascript
const handleChange = async (e) => {
  const value = e.target.value;
  setInput(value);

  const res = await axios.get(`/api/transliterate?text=${value}`);
  setSuggestions([res.data.result]);
};
```

---

## 📊 Excel Export Feature

```python
import pandas as pd

def export_to_excel(data):
    df = pd.DataFrame(data)
    df.to_excel("output.xlsx", index=False)
```

---

## 🧠 Future Improvements

* 🔮 AI-based contextual suggestions (NLP)
* 📚 Custom Nepali dictionary
* ⌨️ Keyboard navigation for suggestions
* 🌍 Multi-language support
* 📱 Mobile responsiveness
* 🔌 Convert into Excel Add-in

---

## 📸 UI Inspiration

Inspired by:

* Google Input Tools
* Notion UI
* Minimal SaaS dashboards

---

## 🧪 Use Cases

* Students typing Nepali assignments
* Data entry operators
* Content creators
* Government form filling

---

## 🤝 Contribution

Contributions are welcome!

1. Fork the repo
2. Create a feature branch
3. Commit your changes
4. Open a Pull Request

---

## 📜 License

MIT License

---

## 👨‍💻 Author

**Sushant Gautam**
Computer Engineering Student | Aspiring Full-Stack + ML Developer

---

## ⭐ Show Your Support

If you like this project, give it a ⭐ on GitHub!
like in some word suggession it give letter W or wrong suggestion there are not correct suggesstion like for butwal it should be बुटवल
also make sure it give suggestion for roman and english word to nepali not only roman 
and when i export excel it should contain only that cell data that no cell number no created at time nothing 
also in add drag-to-select range (mouse drag like Excel) so merge/format selection feels even closer to real MS Excel.
fix the translator and suggestion issue which i see
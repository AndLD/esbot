
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from paddleocr import PaddleOCR
import requests
import uvicorn
import base64
import numpy as np
from PIL import Image
import io
import traceback
import asyncio
import os
import psutil
import resource # Import resource module

app = FastAPI()

class OcrRequest(BaseModel):
    image_url: str

# Initialize PaddleOCR
ocr = PaddleOCR(use_textline_orientation=False, lang='en')

async def log_memory_usage():
    """Logs the process's memory usage every 5 seconds."""
    process = psutil.Process(os.getpid())
    while True:
        mem_info = process.memory_info()
        print(f"[Memory Monitor] RSS: {mem_info.rss / 1024 / 1024:.2f} MB")
        await asyncio.sleep(5)

@app.on_event("startup")
async def startup_event():
    # Print current memory limit
    soft, hard = resource.getrlimit(resource.RLIMIT_AS)
    print(f"Current memory limit (soft, hard): ({soft}, {hard})")
    print("(-1 means no limit)")

    print("Starting background memory monitor...")
    asyncio.create_task(log_memory_usage())

@app.post("/ocr")
async def perform_ocr(request: OcrRequest):
    image_bytes = None
    print(f"Received OCR request for URL: {request.image_url[:100]}...")

    if request.image_url.startswith('data:image'):
        try:
            header, encoded = request.image_url.split(',', 1)
            image_bytes = base64.b64decode(encoded)
        except (ValueError, TypeError) as e:
            print(f"Invalid data URL: {e}")
            raise HTTPException(status_code=400, detail=f"Invalid data URL: {e}")
    else:
        try:
            response = requests.get(request.image_url, stream=True)
            response.raise_for_status()
            image_bytes = response.content
        except requests.exceptions.RequestException as e:
            print(f"Failed to download image: {e}")
            raise HTTPException(status_code=400, detail=f"Failed to download image: {e}")

    if not image_bytes:
        print("Image data is empty after processing URL.")
        raise HTTPException(status_code=400, detail="Could not decode or download image")

    try:
        print("Starting OCR processing...")
        image = Image.open(io.BytesIO(image_bytes)).convert('RGB')
        image_np = np.array(image)

        result = ocr.predict(image_np)
        
        texts = []
        if (result and isinstance(result, list) and len(result) > 0 and
            isinstance(result[0], dict) and 'rec_texts' in result[0]):
            
            texts = result[0]['rec_texts']

        print(f"OCR processing finished. Extracted {len(texts)} lines.")
        return texts
    except Exception as e:
        print("OCR processing failed with an exception:")
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"OCR processing failed: {e}")

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)

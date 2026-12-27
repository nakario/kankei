from fastapi import FastAPI
from pricing import amount

app = FastAPI()


@app.get("/total")
def get_total():
    return {"total": amount(4800, 600)}

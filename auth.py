import os
import jwt
from datetime import datetime, timedelta, timezone
from passlib.context import CryptContext
from fastapi import Request, HTTPException, Depends
import database
from dotenv import load_dotenv

load_dotenv()

SECRET_KEY = os.environ.get("NEXORA_SECRET_KEY", "CHANGE_ME_INSECURE_DEFAULT")
ALGORITHM = "HS256"
TOKEN_EXPIRE_HOURS = int(os.environ.get("TOKEN_EXPIRE_HOURS", 8))
COOKIE_NAME = "access_token"

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")

def hash_password(plain_password: str) -> str:
    return pwd_context.hash(plain_password)

def verify_password(plain_password: str, hashed_password: str) -> bool:
    return pwd_context.verify(plain_password, hashed_password)

def create_access_token(username: str) -> str:
    expire = datetime.now(timezone.utc) + timedelta(hours=TOKEN_EXPIRE_HOURS)
    payload = {"sub": username, "exp": expire}
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)

def authenticate_user(username_or_email: str, password: str):
    user = database.get_user(username_or_email.lower().strip())
    
    # 2. Agar Short ID nahi mila, toh check karo ki kahin usne Email toh nahi daala
    if not user:
        user = database.get_user_by_email(username_or_email.strip())
        
    # 3. Agar dono me se kuch bhi match nahi hua, toh reject
    if not user:
        return None
        
    # 4. Password verify karo
    if not verify_password(password, user["hashed_password"]):
        return None
        
    return user

def get_user_record(request: Request) -> dict:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        raise HTTPException(status_code=401, detail="Not authenticated")
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        username = payload.get("sub")
        if username is None:
            raise HTTPException(status_code=401, detail="Invalid token")
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session expired, please log in again")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid token")
    user = database.get_user(username)
    if not user:
        raise HTTPException(status_code=401, detail="Account no longer exists")
    return user

def get_current_user(user: dict = Depends(get_user_record)) -> str:
    return user["username"]
    
def get_current_admin_user(user: dict = Depends(get_user_record)) -> str:
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Admin privileges required")
    return user["username"]
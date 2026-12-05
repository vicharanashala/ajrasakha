import logging
import socket
from pymongo import MongoClient
import mongomock
from app.config import settings

logger = logging.getLogger(__name__)

class DatabaseManager:
    def __init__(self):
        self.client = None
        self.db = None
        self.is_mock = False
        self._initialize()

    def _is_mongo_reachable(self, host: str = "127.0.0.1", port: int = 27017, timeout: float = 0.2) -> bool:
        """Fast non-blocking probe to avoid Windows IPv6 / connect socket delays."""
        try:
            with socket.create_connection((host, port), timeout=timeout):
                return True
        except (socket.timeout, ConnectionRefusedError, OSError):
            return False

    def _initialize(self):
        # Quick probe before attempting full PyMongo connection
        if self._is_mongo_reachable():
            try:
                live_client = MongoClient(
                    settings.MONGODB_URI,
                    serverSelectionTimeoutMS=500,
                    connectTimeoutMS=500
                )
                live_client.admin.command('ping')
                self.client = live_client
                self.db = self.client[settings.MONGODB_DB_NAME]
                self.is_mock = False
                logger.info("Successfully connected to live MongoDB at %s", settings.MONGODB_URI)
                return
            except Exception as e:
                logger.warning("MongoDB ping failed: %s. Using in-memory store.", e)

        if settings.USE_MOCK_IF_NO_MONGO:
            logger.info("Using embedded MongoDB engine (MongoMock).")
            self.client = mongomock.MongoClient()
            self.db = self.client[settings.MONGODB_DB_NAME]
            self.is_mock = True
        else:
            raise ConnectionError(f"Could not connect to MongoDB at {settings.MONGODB_URI}")

    def get_db(self):
        if self.db is None:
            self._initialize()
        return self.db

    def get_status(self):
        return {
            "connected": self.db is not None,
            "engine": "mongomock (In-Memory Engine)" if self.is_mock else f"MongoDB ({settings.MONGODB_URI})",
            "is_mock": self.is_mock,
            "database_name": settings.MONGODB_DB_NAME
        }

db_manager = DatabaseManager()

def get_db():
    return db_manager.get_db()


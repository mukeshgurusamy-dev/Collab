import type { RoomDO } from './durable/RoomDO.js';

export interface Env {
  DB: D1Database;
  MEDIA_BUCKET?: R2Bucket;
  ROOM_DO: DurableObjectNamespace<RoomDO>;
  JWT_SECRET?: string;
  APP_ORIGIN: string;
  R2_BUCKET_NAME?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  R2_ACCOUNT_ID?: string;
  LIVEKIT_URL?: string;
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;
  /** Optional Oracle Cloud ARM64 Garage/S3 Direct Media Store (200 GB SSD, 10 TB/mo egress) */
  ORACLE_S3_ENDPOINT?: string;
  ORACLE_S3_BUCKET?: string;
  ORACLE_S3_REGION?: string;
  ORACLE_S3_ACCESS_KEY?: string;
  ORACLE_S3_SECRET_KEY?: string;
}

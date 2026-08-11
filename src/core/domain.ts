/**
 * Shared domain types.
 */

export type UserStatus = 'active' | 'suspended' | 'banned' | 'deleted';

export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  username: string;
  passwordHash: string;
  avatarKey: string | null;
  avatarUrl: string | null;
  bio: string | null;
  locale: string;
  timezone: string | null;
  status: UserStatus;
  emailVerifiedAt: Date | null;
  lastSeenAt: Date | null;
  customStatus: string | null;
  tokenVersion: number;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/** A user's effective role set (computed from user_roles). */
export interface AuthContextUser {
  id: string;
  email: string;
  username: string;
  roles: string[];
  status: UserStatus;
  tokenVersion: number;
}

export type ConversationType = 'direct' | 'group' | 'channel';
export type MemberRole = 'owner' | 'admin' | 'member';

export interface ConversationRecord {
  id: string;
  type: ConversationType;
  name: string | null;
  avatarKey: string | null;
  avatarUrl: string | null;
  description: string | null;
  topic: string | null;
  isPublic: boolean;
  isArchived: boolean;
  createdBy: string;
  ownerId: string | null;
  lastMessageAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type MessageType = 'text' | 'image' | 'video' | 'audio' | 'file' | 'system';

export interface MessageRecord {
  id: string;
  conversationId: string;
  senderId: string;
  threadId: string | null;
  replyToId: string | null;
  body: string | null;
  type: MessageType;
  isEdited: boolean;
  editedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

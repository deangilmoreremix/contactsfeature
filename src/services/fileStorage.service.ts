/**
 * File Storage Service
 *
 * Handles file uploads, downloads, and management for the application.
 * Supports Supabase Storage as primary backend with localStorage fallback.
 */

import { supabase } from './supabaseClient';
import { logger } from './logger.service';
import { cacheService } from './cache.service';
import { buildContactFilePath, signContactFileUrl } from '../utils/contactFilePaths';

export interface FileUploadResult {
  success: boolean;
  fileId: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  /** Private bucket path; sign it with getSignedUrl() to open or download. */
  filePath: string;
  uploadedAt: string;
  error?: string;
}

export interface FileMetadata {
  id: string;
  name: string;
  size: number;
  type: string;
  /** Private bucket path (not a URL); sign it with getSignedUrl(). */
  url: string;
  uploadedAt: string;
  uploadedBy: string;
  checksum?: string;
  thumbnailUrl?: string;
  contactId: string;
  filePath: string;
  metadata?: any;
}

class FileStorageService {
  private readonly MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
  private readonly ALLOWED_TYPES = [
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/msword',
    'text/plain',
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp'
  ];

  private readonly BUCKET_NAME = 'contact-files';

  /**
   * Upload a file to storage
   */
  async uploadFile(
    file: File,
    contactId: string,
    metadata?: { description?: string; tags?: string[] }
  ): Promise<FileUploadResult> {
    try {
      // Validate file
      const validation = this.validateFile(file);
      if (!validation.valid) {
        return {
          success: false,
          fileId: '',
          fileName: file.name,
          fileSize: file.size,
          fileType: file.type,
          filePath: '',
          uploadedAt: '',
          error: validation.error || 'Validation failed'
        };
      }

      // Object path is <owner id>/<contact id>/...; storage RLS scopes access by the owner folder
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('You must be signed in to upload files');
      const filePath = buildContactFilePath(user.id, contactId, file.name);

      // Upload to Supabase Storage
      const { error } = await supabase.storage
        .from(this.BUCKET_NAME)
        .upload(filePath, file, {
          cacheControl: '3600',
          upsert: false
        });

      if (error) {
        logger.error('Supabase file upload failed', error);
        throw error;
      }

      // Store metadata in database
      const fileMetadata = {
        contact_id: contactId,
        user_id: user.id,
        file_name: file.name,
        file_size: file.size,
        file_type: file.type,
        file_path: filePath,
        // Column is NOT NULL for historical reasons; the bucket is private so no URL is stored.
        public_url: '',
        checksum: await this.calculateChecksum(file),
        description: metadata?.description || null,
        tags: metadata?.tags || [],
        metadata: metadata || {}
      };

      const { data: insertedFile, error: dbError } = await supabase
        .from('contact_files')
        .insert([fileMetadata])
        .select()
        .maybeSingle();

      if (dbError || !insertedFile) {
        // Do not report success for a file with no metadata row: remove the orphaned object
        logger.error('File metadata storage failed', dbError ?? new Error('No row returned'));
        await supabase.storage.from(this.BUCKET_NAME).remove([filePath]);
        throw dbError ?? new Error('File metadata was not saved');
      }

      const resultFileId = insertedFile.id;

      // Cache file metadata
      cacheService.setFileMetadata(resultFileId, insertedFile);

      logger.info('File uploaded successfully', { fileId: resultFileId, fileName: file.name });

      return {
        success: true,
        fileId: resultFileId,
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type,
        filePath,
        uploadedAt: insertedFile.created_at || new Date().toISOString()
      };

    } catch (error) {
      logger.error('File upload failed', error as Error);
      return {
        success: false,
        fileId: '',
        fileName: file.name,
        fileSize: file.size,
        fileType: file.type,
        filePath: '',
        uploadedAt: '',
        error: (error as Error).message
      };
    }
  }

  /**
   * Upload multiple files
   */
  async uploadFiles(
    files: File[],
    contactId: string,
    metadata?: { description?: string; tags?: string[] }
  ): Promise<FileUploadResult[]> {
    const results: FileUploadResult[] = [];

    for (const file of files) {
      const result = await this.uploadFile(file, contactId, metadata);
      results.push(result);
    }

    return results;
  }

  /**
   * Get file metadata
   */
  async getFileMetadata(fileId: string): Promise<FileMetadata | null> {
    // Check cache first
    const cached = cacheService.getFileMetadata(fileId);
    if (cached) return cached;

    try {
      const { data, error } = await supabase
        .from('contact_files')
        .select('*')
        .eq('id', fileId)
        .maybeSingle();

      if (error || !data) {
        logger.error('Failed to get file metadata', error ?? undefined);
        return null;
      }

      // Transform to FileMetadata format
      const metadata: FileMetadata = {
        id: data.id,
        name: data.file_name,
        size: data.file_size,
        type: data.file_type,
        url: data.file_path,
        uploadedAt: data.created_at,
        uploadedBy: data.user_id || 'unknown',
        checksum: data.checksum,
        thumbnailUrl: data.thumbnail_url,
        contactId: data.contact_id,
        filePath: data.file_path,
        metadata: data.metadata
      };

      // Cache the metadata
      cacheService.setFileMetadata(fileId, metadata);
      return metadata;
    } catch (error) {
      logger.error('File metadata retrieval failed', error as Error);
      return null;
    }
  }

  /**
   * Get all files for a contact
   */
  async getContactFiles(contactId: string): Promise<FileMetadata[]> {
    try {
      const { data, error } = await supabase
        .from('contact_files')
        .select('*')
        .eq('contact_id', contactId)
        .order('created_at', { ascending: false });

      if (error) {
        logger.error('Failed to get contact files', error);
        return [];
      }

      // Transform to FileMetadata format and cache
      const files: FileMetadata[] = (data || []).map(file => {
        const metadata: FileMetadata = {
          id: file.id,
          name: file.file_name,
          size: file.file_size,
          type: file.file_type,
          url: file.file_path,
          uploadedAt: file.created_at,
          uploadedBy: file.user_id || 'unknown',
          checksum: file.checksum,
          thumbnailUrl: file.thumbnail_url,
          contactId: file.contact_id,
          filePath: file.file_path,
          metadata: file.metadata
        };
        cacheService.setFileMetadata(file.id, metadata);
        return metadata;
      });

      return files;
    } catch (error) {
      logger.error('Contact files retrieval failed', error as Error);
      return [];
    }
  }

  /**
   * Delete a file
   */
  async deleteFile(fileId: string): Promise<boolean> {
    try {
      // Get file data from database first
      const { data: fileData, error: fetchError } = await supabase
        .from('contact_files')
        .select('file_path')
        .eq('id', fileId)
        .maybeSingle();

      if (fetchError || !fileData) {
        logger.error('File not found for deletion', undefined, { fileId });
        return false;
      }

      // Delete from storage
      const { error: storageError } = await supabase.storage
        .from(this.BUCKET_NAME)
        .remove([fileData.file_path]);

      if (storageError) {
        logger.error('File storage deletion failed', storageError);
      }

      // Delete metadata from database
      const { error: dbError } = await supabase
        .from('contact_files')
        .delete()
        .eq('id', fileId);

      if (dbError) {
        logger.error('File metadata deletion failed', dbError);
        return false;
      }

      // Remove from cache
      cacheService.invalidateFile(fileId);

      logger.info('File deleted successfully', { fileId });
      return true;
    } catch (error) {
      logger.error('File deletion failed', error as Error);
      return false;
    }
  }

  /**
   * Short-lived signed URL for a stored file (bucket path, or a legacy public URL).
   * Returns null when the caller cannot read the object.
   */
  async getSignedUrl(stored: string): Promise<string | null> {
    return signContactFileUrl(supabase, stored);
  }

  /**
   * Download a file
   */
  async downloadFile(fileId: string): Promise<boolean> {
    try {
      const { data: fileData, error } = await supabase
        .from('contact_files')
        .select('file_name, file_path, public_url')
        .eq('id', fileId)
        .maybeSingle();

      if (error || !fileData) {
        logger.error('File not found for download', undefined, { fileId });
        return false;
      }

      const signedUrl = await signContactFileUrl(supabase, fileData.file_path || fileData.public_url);
      if (!signedUrl) {
        logger.error('Could not create a signed URL for download', undefined, { fileId });
        return false;
      }

      // Create download link
      const link = document.createElement('a');
      link.href = signedUrl;
      link.download = fileData.file_name;
      link.target = '_blank';

      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      logger.info('File download initiated', { fileId });
      return true;
    } catch (error) {
      logger.error('File download failed', error as Error);
      return false;
    }
  }

  /**
   * Generate thumbnail for image files
   */
  async generateThumbnail(file: File): Promise<string | null> {
    if (!file.type.startsWith('image/')) return null;

    return new Promise((resolve) => {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      const img = new Image();

      img.onload = () => {
        // Calculate thumbnail size (max 200px)
        const maxSize = 200;
        const ratio = Math.min(maxSize / img.width, maxSize / img.height);
        canvas.width = img.width * ratio;
        canvas.height = img.height * ratio;

        // Draw thumbnail
        ctx?.drawImage(img, 0, 0, canvas.width, canvas.height);

        // Convert to data URL
        const thumbnailUrl = canvas.toDataURL('image/jpeg', 0.8);
        resolve(thumbnailUrl);
      };

      img.onerror = () => resolve(null);
      img.src = URL.createObjectURL(file);
    });
  }

  /**
   * Validate file before upload
   */
  private validateFile(file: File): { valid: boolean; error?: string } {
    // Check file size
    if (file.size > this.MAX_FILE_SIZE) {
      return {
        valid: false,
        error: `File size (${(file.size / 1024 / 1024).toFixed(1)}MB) exceeds maximum allowed size (10MB)`
      };
    }

    // Check file type
    if (!this.ALLOWED_TYPES.includes(file.type)) {
      return {
        valid: false,
        error: `File type ${file.type} is not supported. Allowed types: PDF, DOC, DOCX, TXT, JPG, PNG, GIF, WebP`
      };
    }

    return { valid: true };
  }

  /**
   * Calculate file checksum for integrity verification
   */
  private async calculateChecksum(file: File): Promise<string> {
    const buffer = await file.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * Clean up temporary files and URLs
   */
  cleanup(): void {
    // Clean up any temporary object URLs
    // This would be called when component unmounts
  }
}

export const fileStorageService = new FileStorageService();
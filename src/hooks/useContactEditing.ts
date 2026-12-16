import React, { useState, useCallback } from 'react';
import { Contact } from '../types/contact';
import { contactService } from '../services/contactService';

interface UseContactEditingProps {
  contact: Contact;
  onUpdate?: ((id: string, updates: Partial<Contact>) => Promise<Contact>) | undefined;
}

export const useContactEditing = ({ contact, onUpdate }: UseContactEditingProps) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editedContact, setEditedContact] = useState<Contact>(contact);
  const [isSaving, setIsSaving] = useState(false);
  const [editingField, setEditingField] = useState<string | null>(null);
  const [showAddField, setShowAddField] = useState(false);
  const [newFieldName, setNewFieldName] = useState('');
  const [newFieldValue, setNewFieldValue] = useState('');
  const [showAddSocial, setShowAddSocial] = useState(false);
  const [selectedSocialPlatform, setSelectedSocialPlatform] = useState('');
  const [socialFieldValue, setSocialFieldValue] = useState('');
  const [showAddSource, setShowAddSource] = useState(false);
  const [addSource, setAddSource] = useState('');
  const [editInterestLevel, setEditInterestLevel] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset edited contact when contact changes
  React.useEffect(() => {
    setEditedContact(contact);
  }, [contact]);

  const persist = useCallback(async (updates: Partial<Contact>): Promise<Contact> => {
    if (!onUpdate) {
      throw new Error('Saving is not available here: no update handler was provided.');
    }
    return onUpdate(contact.id, updates);
  }, [onUpdate, contact.id]);

  const handleSave = useCallback(async () => {
    setIsSaving(true);
    setError(null);
    try {
      const validation = contactService.validateContactData(editedContact);
      if (!validation.isValid) {
        setError(`Validation errors: ${validation.errors.join('; ')}`);
        return;
      }

      // Only send fields that actually changed.
      const changes: Record<string, unknown> = {};
      (Object.keys(editedContact) as (keyof Contact)[]).forEach((key) => {
        if (key === 'id') return;
        if (JSON.stringify(editedContact[key]) !== JSON.stringify(contact[key])) {
          changes[key] = editedContact[key];
        }
      });

      if (Object.keys(changes).length > 0) {
        const updated = await persist(changes as Partial<Contact>);
        setEditedContact(updated);
      }

      setIsEditing(false);
      setEditingField(null);
    } catch (err) {
      console.error('Failed to update contact:', err);
      setError(err instanceof Error ? err.message : 'Failed to save contact.');
    } finally {
      setIsSaving(false);
    }
  }, [editedContact, contact, persist]);

  const handleCancel = useCallback(() => {
    setEditedContact(contact);
    setIsEditing(false);
    setShowAddField(false);
    setNewFieldName('');
    setNewFieldValue('');
    setEditingField(null);
    setError(null);
  }, [contact]);

  const handleEditField = useCallback((field: string, value: any) => {
    setEditedContact(prev => ({ ...prev, [field]: value }));
  }, []);

  const handleStartEditingField = useCallback((field: string) => {
    setEditingField(field);
  }, []);

  const handleSaveField = useCallback(async () => {
    if (!editingField) return;
    try {
      let updates: Partial<Contact> = {};

      if (editingField.startsWith('social_')) {
        const socialProfiles: Record<string, string> = {};
        Object.entries(editedContact.socialProfiles || {}).forEach(([k, v]) => {
          if (typeof v === 'string' && v.trim()) socialProfiles[k] = v.trim();
        });
        updates = { socialProfiles } as Partial<Contact>;
      } else if (editingField.startsWith('custom_')) {
        updates = { customFields: { ...(editedContact.customFields || {}) } };
      } else {
        updates = { [editingField]: editedContact[editingField as keyof Contact] } as Partial<Contact>;
      }

      setError(null);
      const updated = await persist(updates);
      setEditedContact(updated);
      setEditingField(null);
    } catch (err) {
      console.error('Failed to update field:', err);
      setError(err instanceof Error ? err.message : 'Failed to save field.');
      setEditedContact(contact);
      setEditingField(null);
    }
  }, [editingField, editedContact, contact, persist]);

  const handleAddCustomField = useCallback(async (name?: string, value?: string) => {
    const fieldName = (name ?? newFieldName).trim();
    const fieldValue = (value ?? newFieldValue).trim();
    if (!fieldName || !fieldValue) return;

    const customFields = { ...(editedContact.customFields || {}), [fieldName]: fieldValue };
    try {
      setError(null);
      const updated = await persist({ customFields });
      setEditedContact(updated);
      setNewFieldName('');
      setNewFieldValue('');
      setShowAddField(false);
    } catch (err) {
      console.error('Failed to add custom field:', err);
      setError(err instanceof Error ? err.message : 'Failed to add custom field.');
    }
  }, [newFieldName, newFieldValue, editedContact, persist]);

  const handleRemoveCustomField = useCallback(async (fieldName: string) => {
    const customFields = { ...(editedContact.customFields || {}) };
    delete customFields[fieldName];
    try {
      setError(null);
      const updated = await persist({ customFields });
      setEditedContact(updated);
    } catch (err) {
      console.error('Failed to remove custom field:', err);
      setError(err instanceof Error ? err.message : 'Failed to remove custom field.');
    }
  }, [editedContact, persist]);

  const handleToggleFavorite = useCallback(async () => {
    const next = !editedContact.isFavorite;
    setEditedContact(prev => ({ ...prev, isFavorite: next }));
    try {
      setError(null);
      await persist({ isFavorite: next });
    } catch (err) {
      console.error('Failed to update favorite status:', err);
      setError(err instanceof Error ? err.message : 'Failed to update favorite.');
      setEditedContact(prev => ({ ...prev, isFavorite: !next }));
    }
  }, [editedContact.isFavorite, persist]);

  const handleAddSocialProfile = useCallback(async () => {
    if (!selectedSocialPlatform || !socialFieldValue) return;
    const socialProfiles = {
      ...(editedContact.socialProfiles || {}),
      [selectedSocialPlatform]: socialFieldValue
    };
    try {
      setError(null);
      const updated = await persist({ socialProfiles });
      setEditedContact(updated);
      setShowAddSocial(false);
      setSelectedSocialPlatform('');
      setSocialFieldValue('');
    } catch (err) {
      console.error('Failed to add social profile:', err);
      setError(err instanceof Error ? err.message : 'Failed to add social profile.');
    }
  }, [selectedSocialPlatform, socialFieldValue, editedContact, persist]);

  const handleAddSourceToContact = useCallback(async () => {
    if (!addSource || editedContact.sources.includes(addSource)) return;
    const sources = [...editedContact.sources, addSource];
    try {
      setError(null);
      const updated = await persist({ sources });
      setEditedContact(updated);
      setShowAddSource(false);
      setAddSource('');
    } catch (err) {
      console.error('Failed to add source:', err);
      setError(err instanceof Error ? err.message : 'Failed to add source.');
    }
  }, [addSource, editedContact, persist]);

  const handleRemoveSource = useCallback(async (source: string) => {
    const sources = editedContact.sources.filter(s => s !== source);
    try {
      setError(null);
      const updated = await persist({ sources });
      setEditedContact(updated);
    } catch (err) {
      console.error('Failed to remove source:', err);
      setError(err instanceof Error ? err.message : 'Failed to remove source.');
    }
  }, [editedContact, persist]);

  const handleChangeInterestLevel = useCallback(async (level: 'hot' | 'medium' | 'low' | 'cold') => {
    try {
      setError(null);
      const updated = await persist({ interestLevel: level });
      setEditedContact(updated);
      setEditInterestLevel(false);
    } catch (err) {
      console.error('Failed to update interest level:', err);
      setError(err instanceof Error ? err.message : 'Failed to update interest level.');
    }
  }, [persist]);

  return {
    isEditing,
    setIsEditing,
    editedContact,
    setEditedContact,
    isSaving,
    error,
    setError,
    editingField,
    setEditingField,
    showAddField,
    setShowAddField,
    newFieldName,
    setNewFieldName,
    newFieldValue,
    setNewFieldValue,
    showAddSocial,
    setShowAddSocial,
    selectedSocialPlatform,
    setSelectedSocialPlatform,
    socialFieldValue,
    setSocialFieldValue,
    showAddSource,
    setShowAddSource,
    addSource,
    setAddSource,
    editInterestLevel,
    setEditInterestLevel,
    handleSave,
    handleCancel,
    handleEditField,
    handleStartEditingField,
    handleSaveField,
    handleAddCustomField,
    handleRemoveCustomField,
    handleToggleFavorite,
    handleAddSocialProfile,
    handleAddSourceToContact,
    handleRemoveSource,
    handleChangeInterestLevel,
  };
};
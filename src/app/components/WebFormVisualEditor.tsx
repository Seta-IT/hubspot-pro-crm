'use client';

import React, { useState } from 'react';
import { GripVertical, Plus, Trash2, Eye } from 'lucide-react';
import type { LifecycleStage, WebForm, WebFormField, WebFormFieldType, WebFormTargetType } from '../../db/types';
import {
  defaultFieldForType,
  reorderFields,
  WEB_FORM_FIELD_PALETTE,
} from '../../modules/web-forms/form-fields';

export interface WebFormEditorValue {
  name: string;
  title: string;
  description: string;
  targetType: WebFormTargetType;
  lifecycleStageOnSubmit: LifecycleStage;
  autoCreateDeal: boolean;
  autoCreateTicket: boolean;
  submitButtonText: string;
  redirectUrl: string;
  requireLgpdConsent: boolean;
  lgpdConsentText: string;
  isActive: boolean;
  fields: WebFormField[];
}

export function formToEditorValue(form: WebForm): WebFormEditorValue {
  return {
    name: form.name,
    title: form.title,
    description: form.description,
    targetType: form.targetType,
    lifecycleStageOnSubmit: form.lifecycleStageOnSubmit,
    autoCreateDeal: form.autoCreateDeal,
    autoCreateTicket: form.autoCreateTicket,
    submitButtonText: form.submitButtonText,
    redirectUrl: form.redirectUrl || '',
    requireLgpdConsent: form.requireLgpdConsent !== false,
    lgpdConsentText: form.lgpdConsentText || '',
    isActive: form.isActive,
    fields: form.fields.map((f) => ({ ...f, options: f.options ? [...f.options] : undefined })),
  };
}

export function emptyEditorValue(): WebFormEditorValue {
  return {
    name: '',
    title: 'Solicite uma proposta',
    description: '',
    targetType: 'LEAD_CAPTURE',
    lifecycleStageOnSubmit: 'MQL',
    autoCreateDeal: false,
    autoCreateTicket: false,
    submitButtonText: 'Enviar',
    redirectUrl: '',
    requireLgpdConsent: true,
    lgpdConsentText:
      'Autorizo o tratamento dos meus dados pela Seta Telecom LTDA para contato comercial, com direito de descadastro a qualquer momento.',
    isActive: true,
    fields: [
      { name: 'firstName', label: 'Nome Completo', type: 'TEXT', required: true, placeholder: 'Nome Completo' },
      { name: 'email', label: 'E-mail Corporativo', type: 'EMAIL', required: true, placeholder: 'E-mail Corporativo' },
    ],
  };
}

interface WebFormVisualEditorProps {
  value: WebFormEditorValue;
  onChange: (next: WebFormEditorValue) => void;
}

export default function WebFormVisualEditor({ value, onChange }: WebFormVisualEditorProps) {
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const patch = (partial: Partial<WebFormEditorValue>) => onChange({ ...value, ...partial });
  const selected = value.fields[selectedIndex] || value.fields[0];

  const addType = (type: WebFormFieldType) => {
    const field = defaultFieldForType(type, value.fields.map((f) => f.name));
    const fields = [...value.fields, field];
    patch({ fields });
    setSelectedIndex(fields.length - 1);
  };

  const updateField = (index: number, partial: Partial<WebFormField>) => {
    const fields = value.fields.map((f, i) => (i === index ? { ...f, ...partial } : f));
    patch({ fields });
  };

  const removeField = (index: number) => {
    const fields = value.fields.filter((_, i) => i !== index);
    patch({ fields });
    setSelectedIndex(Math.max(0, index - 1));
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
      <aside className="xl:col-span-3 bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-900 mb-1">Paleta de campos</h3>
        <p className="text-[11px] text-slate-500 mb-3">Arraste para o formulário ou clique para adicionar.</p>
        <div className="space-y-1.5">
          {WEB_FORM_FIELD_PALETTE.map((item) => (
            <button
              key={item.type}
              type="button"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('application/x-stihub-field-type', item.type);
                e.dataTransfer.effectAllowed = 'copy';
              }}
              onClick={() => addType(item.type)}
              className="w-full text-left rounded-xl border border-slate-200 px-3 py-2 hover:border-accent/50 hover:bg-orange-50/50 transition"
            >
              <div className="text-xs font-semibold text-slate-800">{item.label}</div>
              <div className="text-[11px] text-slate-500">{item.description}</div>
            </button>
          ))}
        </div>
      </aside>

      <section
        className="xl:col-span-5 bg-white rounded-2xl border border-slate-200 p-4 shadow-sm"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const type = e.dataTransfer.getData('application/x-stihub-field-type') as WebFormFieldType;
          if (type) addType(type);
        }}
      >
        <h3 className="text-sm font-semibold text-slate-900 mb-3">Formulário</h3>
        <div className="space-y-3 mb-4">
          <input
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            placeholder="Nome interno"
            value={value.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
          <input
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            placeholder="Título exibido"
            value={value.title}
            onChange={(e) => patch({ title: e.target.value })}
          />
          <textarea
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            rows={2}
            placeholder="Descrição"
            value={value.description}
            onChange={(e) => patch({ description: e.target.value })}
          />
        </div>
        <ul className="space-y-2 min-h-[120px]">
          {value.fields.map((field, index) => (
            <li
              key={`${field.name}-${index}`}
              draggable
              onDragStart={() => setDragIndex(index)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIndex === null || dragIndex === index) return;
                patch({ fields: reorderFields(value.fields, dragIndex, index) });
                setSelectedIndex(index);
                setDragIndex(null);
              }}
              onClick={() => setSelectedIndex(index)}
              className={`flex items-center gap-2 rounded-xl border px-3 py-2 cursor-pointer ${
                selectedIndex === index ? 'border-accent bg-orange-50/60' : 'border-slate-200 bg-slate-50'
              }`}
            >
              <GripVertical className="w-4 h-4 text-slate-400 shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium text-slate-800 truncate">{field.label || field.name}</div>
                <div className="text-[11px] text-slate-500">
                  {field.type}
                  {field.required ? ' · obrigatório' : ''}
                </div>
              </div>
              <button
                type="button"
                aria-label={`Remover ${field.label || field.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  removeField(index);
                }}
                className="p-1 text-slate-400 hover:text-red-600"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() => addType('TEXT')}
          className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-accent"
        >
          <Plus className="w-3.5 h-3.5" />
          Adicionar campo de texto
        </button>
      </section>

      <aside className="xl:col-span-4 space-y-4">
        {selected && (
          <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
            <h3 className="text-sm font-semibold text-slate-900 mb-3">Propriedades</h3>
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Rótulo</label>
            <input
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm mb-2"
              value={selected.label}
              onChange={(e) => updateField(selectedIndex, { label: e.target.value })}
            />
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Placeholder</label>
            <input
              className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm mb-2"
              value={selected.placeholder || ''}
              onChange={(e) => updateField(selectedIndex, { placeholder: e.target.value })}
            />
            <label className="inline-flex items-center gap-2 text-sm text-slate-700 mb-3">
              <input
                type="checkbox"
                checked={selected.required}
                onChange={(e) => updateField(selectedIndex, { required: e.target.checked })}
              />
              Obrigatório
            </label>
            {selected.type === 'SELECT' && (
              <>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Opções (uma por linha)</label>
                <textarea
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  rows={5}
                  value={(selected.options || []).join('\n')}
                  onChange={(e) =>
                    updateField(selectedIndex, {
                      options: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean),
                    })
                  }
                />
              </>
            )}
          </div>
        )}

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900 mb-3 inline-flex items-center gap-1">
            <Eye className="w-4 h-4" /> Pré-visualização ao vivo
          </h3>
          <div className="rounded-xl border border-slate-200 p-4 bg-slate-50">
            <h4 className="text-base font-semibold text-slate-900 mb-1">{value.title || 'Formulário'}</h4>
            {value.description ? <p className="text-xs text-slate-500 mb-3">{value.description}</p> : null}
            <div className="space-y-2">
              {value.fields
                .filter((f) => f.type !== 'HIDDEN')
                .map((field) => (
                  <div key={field.name}>
                    {field.type === 'LGPD_CONSENT' || field.type === 'CHECKBOX' ? (
                      <label className="flex items-start gap-2 text-xs text-slate-700">
                        <input type="checkbox" disabled />
                        <span>{field.type === 'LGPD_CONSENT' ? value.lgpdConsentText || field.label : field.label}</span>
                      </label>
                    ) : field.type === 'TEXTAREA' ? (
                      <>
                        <div className="text-[11px] font-semibold text-slate-600 mb-1">
                          {field.label}
                          {field.required ? ' *' : ''}
                        </div>
                        <textarea disabled rows={2} className="w-full rounded-md border border-slate-200 px-2 py-1 text-sm bg-white" placeholder={field.placeholder} />
                      </>
                    ) : field.type === 'SELECT' ? (
                      <>
                        <div className="text-[11px] font-semibold text-slate-600 mb-1">
                          {field.label}
                          {field.required ? ' *' : ''}
                        </div>
                        <select disabled className="w-full rounded-md border border-slate-200 px-2 py-1 text-sm bg-white">
                          <option>{field.placeholder || 'Selecione'}</option>
                          {(field.options || []).map((o) => (
                            <option key={o}>{o}</option>
                          ))}
                        </select>
                      </>
                    ) : (
                      <>
                        <div className="text-[11px] font-semibold text-slate-600 mb-1">
                          {field.label}
                          {field.required ? ' *' : ''}
                        </div>
                        <input
                          disabled
                          className="w-full rounded-md border border-slate-200 px-2 py-1 text-sm bg-white"
                          placeholder={field.placeholder}
                          type={field.type === 'EMAIL' ? 'email' : field.type === 'DATE' ? 'date' : 'text'}
                        />
                      </>
                    )}
                  </div>
                ))}
              {value.requireLgpdConsent && !value.fields.some((f) => f.type === 'LGPD_CONSENT') && (
                <label className="flex items-start gap-2 text-xs text-slate-700">
                  <input type="checkbox" disabled />
                  <span>{value.lgpdConsentText}</span>
                </label>
              )}
              <button type="button" disabled className="mt-2 rounded-md bg-[#37761D] text-white text-sm font-semibold px-4 py-2">
                {value.submitButtonText || 'Enviar'}
              </button>
            </div>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2 text-sm">
          <label className="block text-[11px] font-semibold text-slate-500">Texto do botão</label>
          <input
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            value={value.submitButtonText}
            onChange={(e) => patch({ submitButtonText: e.target.value })}
          />
          <label className="block text-[11px] font-semibold text-slate-500">URL de redirecionamento</label>
          <input
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
            value={value.redirectUrl}
            onChange={(e) => patch({ redirectUrl: e.target.value })}
            placeholder="https://setatelecom.com.br/blog/"
          />
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={value.requireLgpdConsent} onChange={(e) => patch({ requireLgpdConsent: e.target.checked })} />
            Exigir consentimento LGPD
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={value.autoCreateDeal} onChange={(e) => patch({ autoCreateDeal: e.target.checked })} />
            Criar negócio automaticamente
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={value.autoCreateTicket} onChange={(e) => patch({ autoCreateTicket: e.target.checked })} />
            Abrir chamado automaticamente
          </label>
          <label className="inline-flex items-center gap-2">
            <input type="checkbox" checked={value.isActive} onChange={(e) => patch({ isActive: e.target.checked })} />
            Formulário ativo
          </label>
        </div>
      </aside>
    </div>
  );
}

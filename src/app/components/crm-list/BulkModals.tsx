'use client';
import React, { useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { BULK_DELETE_CONFIRM_WORD, isBulkDeleteConfirmed } from '../../lib/crm-list';

function Shell({ title, onClose, children, footer, testId }: { title: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode; testId: string }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={title} data-testid={testId}>
      <button type="button" aria-label="Fechar" className="absolute inset-0 bg-[#2d3e50]/40 cursor-default" onClick={onClose} />
      <div className="relative w-full max-w-md bg-white rounded-[6px] shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 bg-[#00a4bd] text-white">
          <h2 className="text-sm font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Fechar" className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 space-y-3 text-xs text-[#33475b]">{children}</div>
        <div className="flex justify-end gap-2 px-5 py-3 border-t border-[#cbd6e2] bg-[#f5f8fa]">{footer}</div>
      </div>
    </div>
  );
}

const CANCEL = 'px-3 py-1.5 rounded-[4px] border border-[#cbd6e2] bg-white text-xs font-semibold text-[#33475b] cursor-pointer';
const OK = 'px-3 py-1.5 rounded-[4px] bg-[#425b76] text-white text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

export function BulkAssignModal(props: {
  count: number;
  noun: string;
  owners: Array<{ id: string; name: string }>;
  busy?: boolean;
  onConfirm: (owner: { id: string; name: string }) => void;
  onClose: () => void;
  testId: string;
}) {
  const [ownerId, setOwnerId] = useState('');
  const owner = props.owners.find((o) => o.id === ownerId);
  return (
    <Shell
      title={'Atribuir ' + props.count + ' ' + props.noun}
      onClose={props.onClose}
      testId={props.testId + '-assign-modal'}
      footer={
        <>
          <button type="button" onClick={props.onClose} className={CANCEL}>
            Cancelar
          </button>
          <button type="button" disabled={!owner || props.busy} onClick={() => owner && props.onConfirm(owner)} className={OK}>
            {props.busy ? 'Atribuindo...' : 'Atribuir'}
          </button>
        </>
      }
    >
      <label className="block font-semibold">
        Proprietário
        <select value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className="mt-1 w-full px-2 py-1.5 rounded border border-[#cbd6e2]" aria-label="Proprietário">
          <option value="">Selecione o proprietário</option>
          {props.owners.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </label>
      {!props.owners.length ? <p className="text-[#7c98b6]">Nenhum usuário ativo disponível.</p> : null}
    </Shell>
  );
}

export interface BulkEditField {
  id: string;
  label: string;
  options?: Array<{ value: string; label: string }>;
  maxLength?: number;
  /** Valor obrigatório (sem a opção "(vazio)"). */
  required?: boolean;
}

export function BulkEditModal(props: {
  count: number;
  noun: string;
  fields: BulkEditField[];
  busy?: boolean;
  onConfirm: (fieldId: string, value: string) => void;
  onClose: () => void;
  testId: string;
}) {
  const [fieldId, setFieldId] = useState(props.fields[0]?.id || '');
  const [value, setValue] = useState('');
  const field = props.fields.find((f) => f.id === fieldId);
  return (
    <Shell
      title={'Editar ' + props.count + ' ' + props.noun}
      onClose={props.onClose}
      testId={props.testId + '-edit-modal'}
      footer={
        <>
          <button type="button" onClick={props.onClose} className={CANCEL}>
            Cancelar
          </button>
          <button type="button" disabled={!field || props.busy || (field.required === true && !value)} onClick={() => field && props.onConfirm(field.id, value)} className={OK}>
            {props.busy ? 'Atualizando...' : 'Atualizar'}
          </button>
        </>
      }
    >
      <label className="block font-semibold">
        Propriedade a atualizar
        <select
          value={fieldId}
          onChange={(e) => {
            setFieldId(e.target.value);
            setValue('');
          }}
          className="mt-1 w-full px-2 py-1.5 rounded border border-[#cbd6e2]"
          aria-label="Propriedade a atualizar"
        >
          {props.fields.map((f) => (
            <option key={f.id} value={f.id}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      {field ? (
        <label className="block font-semibold">
          Novo valor
          {field.options ? (
            <select value={value} onChange={(e) => setValue(e.target.value)} className="mt-1 w-full px-2 py-1.5 rounded border border-[#cbd6e2]" aria-label="Novo valor">
              <option value="">{field.required ? 'Selecione' : '(vazio)'}</option>
              {field.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : (
            <input value={value} maxLength={field.maxLength || 200} onChange={(e) => setValue(e.target.value)} className="mt-1 w-full px-2 py-1.5 rounded border border-[#cbd6e2]" aria-label="Novo valor" />
          )}
        </label>
      ) : null}
      <p className="text-[#516f90]">O valor é aplicado a todos os registros selecionados. Os que o servidor recusar continuam como estão.</p>
    </Shell>
  );
}

export function BulkDeleteModal(props: {
  count: number;
  noun: string;
  blockedCount?: number;
  blockedReason?: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  testId: string;
}) {
  const [typed, setTyped] = useState('');
  const ok = isBulkDeleteConfirmed(typed, props.count);
  return (
    <Shell
      title={'Excluir ' + props.count + ' ' + props.noun + '?'}
      onClose={props.onClose}
      testId={props.testId + '-delete-modal'}
      footer={
        <>
          <button type="button" onClick={props.onClose} className={CANCEL}>
            Cancelar
          </button>
          <button type="button" disabled={!ok || props.busy} onClick={props.onConfirm} className="px-3 py-1.5 rounded-[4px] bg-[#d9374b] text-white text-xs font-semibold cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed" data-testid={props.testId + '-delete-confirm'}>
            {props.busy ? 'Excluindo...' : 'Excluir ' + props.count}
          </button>
        </>
      }
    >
      <div className="flex gap-2 p-3 rounded bg-[#fde8ea] text-[#a3232f]">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>
          Você vai excluir <strong>{props.count}</strong> {props.noun}. Esta ação não pode ser desfeita. Registros em uso (proposta, contrato, chamado) não são excluídos.
        </span>
      </div>
      {props.blockedCount ? (
        <p className="text-[#a3232f] font-semibold">
          {props.blockedCount} {props.blockedCount === 1 ? 'registro selecionado ficará de fora' : 'registros selecionados ficarão de fora'}: {props.blockedReason}
        </p>
      ) : null}
      <label className="block font-semibold">
        Digite {BULK_DELETE_CONFIRM_WORD} para confirmar
        <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="mt-1 w-full px-2 py-1.5 rounded border border-[#cbd6e2]" aria-label={'Digite ' + BULK_DELETE_CONFIRM_WORD + ' para confirmar'} data-testid={props.testId + '-delete-input'} />
      </label>
    </Shell>
  );
}

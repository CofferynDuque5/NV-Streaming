import { randomBytes } from 'node:crypto';
import type { ProveedorIa } from '@nv/shared';
import { Inject, Injectable } from '@nestjs/common';
import { ENTORNO } from '../../comun/tokens.js';
import type { Entorno } from '../../config/entorno.js';
import {
  codigoSeguro,
  comoObjeto,
  type Disponibilidad,
  type EntradaModelo,
  entero,
  ErrorProveedorIa,
  type LlamadaHerramienta,
  pedirJson,
  type ProveedorAsistente,
  type SalidaModelo,
} from './proveedor.js';

export const URL_API_GEMINI = 'https://generativelanguage.googleapis.com/v1beta/openai';
export const URL_API_GROQ = 'https://api.groq.com/openai/v1';
const TIEMPO_LIMITE_MS = 60_000;

interface Ajustes {
  /** Nombre del servicio para los mensajes de error. */
  servicio: string;
  base: string;
  clave: string;
  variableClave: string;
  modelo: string;
  variableModelo: string;
  /** Límite de tokens de la respuesta, con el nombre que usa cada servicio, y ajustes propios. */
  opciones: (maxTokens: number) => Record<string, unknown>;
}

/**
 * Motor para cualquier servicio con la API de «chat completions» de OpenAI
 * (`POST {base}/chat/completions`), sin SDK. Las herramientas van como `tools:
 * [{ type: "function", function: { name, description, parameters } }]`, el modelo
 * responde con `tool_calls` (argumentos en texto JSON) y cada resultado vuelve como un
 * mensaje `{ role: "tool", tool_call_id, content }`.
 */
abstract class ProveedorCompatibleOpenAi implements ProveedorAsistente {
  abstract readonly proveedor: ProveedorIa;
  readonly modelo: string;
  tiempoLimiteMs = TIEMPO_LIMITE_MS;

  constructor(private readonly ajustes: Ajustes) {
    this.modelo = ajustes.modelo;
  }

  disponible(): Disponibilidad {
    const { clave, variableClave, modelo, variableModelo } = this.ajustes;
    if (!clave) return { ok: false, motivo: `Falta ${variableClave} en el entorno.` };
    if (!modelo) return { ok: false, motivo: `Falta ${variableModelo} en el entorno.` };
    return { ok: true, motivo: null };
  }

  async responder(e: EntradaModelo): Promise<SalidaModelo> {
    const { servicio, base, clave, opciones } = this.ajustes;
    const d = this.disponible();
    if (!d.ok) throw new ErrorProveedorIa(d.motivo ?? `${servicio} no está configurado.`);
    const r = await pedirJson(
      `${base.replace(/\/+$/, '')}/chat/completions`,
      {
        metodo: 'POST',
        cabeceras: { authorization: `Bearer ${clave}` },
        cuerpo: {
          model: e.modelo || this.modelo,
          messages: aMensajesOpenAi(e),
          ...(e.herramientas.length
            ? {
                tools: e.herramientas.map((h) => ({
                  type: 'function',
                  function: {
                    name: h.nombre,
                    description: h.descripcion,
                    parameters: h.esquemaJson,
                  },
                })),
              }
            : {}),
          stream: false,
          ...opciones(e.maxTokens),
        },
      },
      Math.min(this.tiempoLimiteMs, e.plazoMs ?? Infinity),
      servicio,
    );
    if (r.estado >= 400) throw this.error(r.estado, r.cuerpo);

    const c = comoObjeto(r.cuerpo);
    const opcion = comoObjeto(Array.isArray(c['choices']) ? c['choices'][0] : null);
    const mensaje = comoObjeto(opcion['message']);
    const uso = comoObjeto(c['usage']);
    const llamadas = leerLlamadas(mensaje['tool_calls']);
    return {
      texto: typeof mensaje['content'] === 'string' ? mensaje['content'].trim() : '',
      llamadas,
      tokensEntrada: entero(uso['prompt_tokens']),
      tokensSalida: entero(uso['completion_tokens']),
      detenido: llamadas.length
        ? 'herramientas'
        : opcion['finish_reason'] === 'length'
          ? 'limite'
          : 'fin',
    };
  }

  /** Error de la API sin el mensaje del cuerpo (solo el estado y el tipo). */
  private error(estado: number, cuerpo: unknown): ErrorProveedorIa {
    const { servicio, variableClave, variableModelo } = this.ajustes;
    // Gemini envuelve el error en una lista de un elemento.
    const raiz = comoObjeto(Array.isArray(cuerpo) ? cuerpo[0] : cuerpo);
    const detalle = comoObjeto(raiz['error']);
    const tipo = codigoSeguro(detalle['type']) ?? codigoSeguro(detalle['status']);
    const conTipo = `${estado}${tipo ? `: ${tipo}` : ''}`;
    if (estado === 401 || estado === 403) {
      return new ErrorProveedorIa(
        `${servicio} rechazó la clave (${estado}). Revisa ${variableClave}.`,
      );
    }
    if (estado === 404) {
      return new ErrorProveedorIa(
        `${servicio} no reconoce el modelo configurado. Revisa ${variableModelo} o el modelo del panel.`,
      );
    }
    if (estado === 429) {
      return new ErrorProveedorIa(
        `${servicio} alcanzó el límite del plan gratuito (429). Inténtalo en un momento.`,
      );
    }
    return new ErrorProveedorIa(
      estado >= 500
        ? `${servicio} no pudo responder (${conTipo}).`
        : `${servicio} rechazó la petición (${conTipo}).`,
    );
  }
}

/** Google AI Studio (Gemini), con nivel gratuito. */
@Injectable()
export class ProveedorGemini extends ProveedorCompatibleOpenAi {
  readonly proveedor = 'gemini' as const;

  constructor(@Inject(ENTORNO) e: Entorno) {
    super({
      servicio: 'Gemini',
      base: e.GEMINI_API_URL || URL_API_GEMINI,
      clave: e.GEMINI_API_KEY,
      variableClave: 'GEMINI_API_KEY',
      modelo: e.GEMINI_MODELO,
      variableModelo: 'GEMINI_MODELO',
      // Razona poco: lo que piensa también gasta el límite de tokens de la respuesta.
      opciones: (maximo) => ({ max_tokens: maximo * 2, reasoning_effort: 'low' }),
    });
  }
}

/** Groq (modelos abiertos en su nube), con nivel gratuito. */
@Injectable()
export class ProveedorGroq extends ProveedorCompatibleOpenAi {
  readonly proveedor = 'groq' as const;

  constructor(@Inject(ENTORNO) e: Entorno) {
    super({
      servicio: 'Groq',
      base: e.GROQ_API_URL || URL_API_GROQ,
      clave: e.GROQ_API_KEY,
      variableClave: 'GROQ_API_KEY',
      modelo: e.GROQ_MODELO,
      variableModelo: 'GROQ_MODELO',
      opciones: (maximo) => ({ max_completion_tokens: maximo * 2, temperature: 0.2 }),
    });
  }
}

/** Historial neutro → mensajes de «chat completions». */
export function aMensajesOpenAi(
  e: Pick<EntradaModelo, 'sistema' | 'mensajes'>,
): Record<string, unknown>[] {
  const salida: Record<string, unknown>[] = [{ role: 'system', content: e.sistema }];
  for (const m of e.mensajes) {
    if (m.rol === 'usuario') salida.push({ role: 'user', content: m.texto });
    else if (m.rol === 'herramienta') {
      for (const r of m.resultados) {
        salida.push({ role: 'tool', tool_call_id: r.id, content: r.contenido });
      }
    } else if (m.llamadas?.length) {
      salida.push({
        role: 'assistant',
        content: m.texto || null,
        tool_calls: m.llamadas.map((l) => ({
          id: l.id,
          type: 'function',
          function: { name: l.nombre, arguments: JSON.stringify(comoObjeto(l.argumentos)) },
          ...(l.firma === undefined ? {} : { extra_content: l.firma }),
        })),
      });
    } else if (m.texto) salida.push({ role: 'assistant', content: m.texto });
  }
  return salida;
}

function leerLlamadas(crudas: unknown): LlamadaHerramienta[] {
  if (!Array.isArray(crudas)) return [];
  return crudas.flatMap((x: unknown, i) => {
    const o = comoObjeto(x);
    const f = comoObjeto(o['function']);
    const nombre = codigoSeguro(f['name']);
    if (!nombre) return [];
    let argumentos: unknown = f['arguments'];
    if (typeof argumentos === 'string') {
      try {
        argumentos = JSON.parse(argumentos);
      } catch {
        argumentos = {};
      }
    }
    return [
      {
        id: codigoSeguro(o['id']) ?? `llamada_${i}_${randomBytes(4).toString('hex')}`,
        nombre,
        argumentos: argumentos ?? {},
        // Los modelos Gemini 3 exigen de vuelta su firma de razonamiento con cada llamada.
        ...(o['extra_content'] === undefined ? {} : { firma: o['extra_content'] }),
      },
    ];
  });
}

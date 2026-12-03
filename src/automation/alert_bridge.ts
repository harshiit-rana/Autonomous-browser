/**
 * Project Aegis - Notification & Generic HMAC Webhook Alert Bridge (#246 [WSP-06])
 */

import * as crypto from 'node:crypto';

export interface AlertMessage {
  channel: 'os_notification' | 'webhook';
  title: string;
  body: string;
  actionUrl?: string;
  timestamp: number;
}

export interface AlertChannelConfig {
  channel: AlertMessage['channel'];
  webhookUrl?: string;
  hmacSecret?: string;
}

export class MessagingAlertBridge {
  private channels: Map<string, AlertChannelConfig> = new Map();

  public registerChannel(id: string, config: AlertChannelConfig): void {
    this.channels.set(id, config);
  }

  public static signPayload(payloadJson: string, secret: string): string {
    return 'sha256=' + crypto.createHmac('sha256', secret).update(payloadJson).digest('hex');
  }

  public async sendAlert(channelId: string, alert: Omit<AlertMessage, 'timestamp'>): Promise<boolean> {
    const config = this.channels.get(channelId);
    if (!config) {
      return false;
    }

    const payload = {
      ...alert,
      timestamp: Date.now(),
    };

    if (config.channel === 'os_notification') {
      try {
        const { Notification } = require('electron');
        if (Notification?.isSupported?.()) {
          new Notification({ title: payload.title, body: payload.body }).show();
          return true;
        }
      } catch {}
      return false;
    }

    if (!config.webhookUrl) return false;

    try {
      const bodyStr = JSON.stringify(payload);
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (config.hmacSecret) {
        headers['X-Aegis-Signature-256'] = MessagingAlertBridge.signPayload(bodyStr, config.hmacSecret);
      }
      const res = await fetch(config.webhookUrl, {
        method: 'POST',
        headers,
        body: bodyStr,
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}

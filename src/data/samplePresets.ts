import { SupportedLanguage } from '../types';

export const SAMPLE_CODES: Record<SupportedLanguage, Record<string, string>> = {
  Python: {
    default: `def process_order(order_data):
    # This is a very long method to trigger the smell detector
    print("Starting process")
    if not order_data: return False
        
    if "id" not in order_data: print("Missing ID")
    if "items" not in order_data: print("Missing items")
    if len(order_data.get("items", [])) == 0: print("No items")
        
    total = 0
    for item in order_data.get("items", []):
        price = item.get("price", 0)
        qty = item.get("qty", 1)
        discount = item.get("discount", 0)
        total += (price * qty) - discount
        
    print(f"Total is {total}")
    return True
`,
    ecommerce_god_class: `class OrderManagementSystem:
    def __init__(self):
        self.orders = []
        self.users = {}
        self.inventory = {}
        self.logs = []

    def authenticate_user(self, username, password, token, ip_address, session_id):
        if not username or not password:
            return False
        if token != "valid_token":
            return False
        print(f"User {username} authenticated from {ip_address}")
        return True

    def calculate_tax_and_shipping(self, subtotal, state_code, zip_code, weight, is_priority, promo_code):
        tax_rate = 0.08 if state_code == "CA" else 0.05
        shipping = 10.0 if weight > 5 else 5.0
        if is_priority:
            shipping += 15.0
        if promo_code == "FREESHIP":
            shipping = 0.0
        return (subtotal * tax_rate) + shipping

    def process_order(self, order_id, user_id, items, payment_token, shipping_address):
        print(f"Processing order {order_id} for user {user_id}")
        if not items:
            return False
        
        total = 0
        for item in items:
            price = item.get("price", 0)
            qty = item.get("qty", 1)
            total += price * qty
            
        print(f"Charged {total} using token {payment_token}")
        return True

    def generate_invoice_pdf(self, order_id):
        pass

    def send_confirmation_email(self, user_id, order_id):
        pass

    def restock_inventory(self, item_id, quantity):
        pass
`,
    complex_payment_processor: `def execute_payment_transaction(account_id, recipient_id, amount, currency, routing_number, swift_code, auth_key, callback_url, retry_limit):
    # Too Many Parameters smell & High Complexity
    print("Initiating financial transaction...")
    if amount <= 0:
        print("Invalid amount")
        return {"status": "FAILED", "code": 400}
        
    if not auth_key or len(auth_key) < 10:
        print("Invalid auth key")
        return {"status": "UNAUTHORIZED", "code": 401}
        
    fee = 0
    if currency == "USD":
        fee = amount * 0.02
    elif currency == "EUR":
        fee = amount * 0.025
    else:
        fee = amount * 0.04
        
    net_transfer = amount - fee
    print(f"Transferring net {net_transfer} {currency} to {recipient_id} via {routing_number}")
    return {"status": "SUCCESS", "net": net_transfer, "fee": fee}
`,
    nested_auth_service: `class UserSessionData:
    # Data Class smell (0 methods, holds raw fields)
    pass

def verify_multi_factor_token(user_id, token, secret, timestamp, salt):
    # High cyclomatic complexity with nested control flow
    if user_id:
        if token:
            if len(token) == 6:
                if secret:
                    if salt:
                        print("MFA verified successfully")
                        return True
                    else:
                        print("Missing salt")
                else:
                    print("Missing secret")
            else:
                print("Invalid token length")
        else:
            print("Missing token")
    return False
`
  },

  Java: {
    default: `class OrderProcessor {
    public void method1() {}
    public void method2() {}
    public void method3() {}
    public void method4() {}
    public void method5() {}
    public void method6() {}
    
    public boolean processOrder(String orderId, String userId, String token, String data) {
        // Too Many Parameters & Long Method
        System.out.println("Starting process");
        if (data == null) {
            return false;
        }
        System.out.println("Validating ID: " + orderId);
        System.out.println("Validating Token: " + token);
        System.out.println("Fetching user: " + userId);
        System.out.println("Processing items...");
        System.out.println("Calculating total...");
        System.out.println("Saving to DB...");
        System.out.println("Done!");
        return true;
    }
}`,
    ecommerce_god_class: `class OrderService {
    public void createOrder() {}
    public void updateOrder() {}
    public void cancelOrder() {}
    public void refundOrder() {}
    public void notifyCustomer() {}
    public void calculateTax() {}
    public void chargeCard() {}
    
    public boolean processBatch(String batchId, String region, String merchantId, String token) {
        if (batchId == null || merchantId == null) return false;
        System.out.println("Executing batch for " + merchantId);
        return true;
    }
}`,
    complex_payment_processor: `class PaymentGateway {
    public boolean executeTransaction(String accId, String recId, double amount, String currency, String routing, String swift, String key) {
        if (amount <= 0) return false;
        if (key == null) return false;
        System.out.println("Processing " + amount + " " + currency);
        return true;
    }
}`,
    nested_auth_service: `class AuthPayload {
    // Data class
}

class SecurityManager {
    public boolean verify(String user, String pass, String pin, String otp) {
        if (user != null) {
            if (pass != null) {
                if (pin != null) {
                    if (otp != null) {
                        return true;
                    }
                }
            }
        }
        return false;
    }
}`
  },

  JavaScript: {
    default: `class OrderProcessor {
  processOrder(orderId, userId, token, data) {
    // Too Many Parameters & Long Method
    console.log("Starting process");
    if (!data) return false;
    
    console.log("Validating ID " + orderId);
    console.log("Validating Token " + token);
    console.log("Fetching user " + userId);
    console.log("Processing items...");
    console.log("Calculating total...");
    console.log("Saving to DB...");
    console.log("Done!");
    return true;
  }
}`,
    ecommerce_god_class: `class EnterpriseOrderSystem {
  createOrder() {}
  updateOrder() {}
  cancelOrder() {}
  refundOrder() {}
  dispatchWebhook() {}
  syncInventory() {}

  executeCheckout(cartId, userId, couponCode, paymentMethod, address, isGift) {
    if (!cartId || !userId) return false;
    console.log("Executing checkout for " + userId);
    return true;
  }
}`,
    complex_payment_processor: `function processPayment(account, recipient, amount, currency, routing, swift, token) {
  if (amount <= 0 || !token) return false;
  let fee = currency === 'USD' ? amount * 0.02 : amount * 0.04;
  console.log("Transferring " + (amount - fee));
  return true;
}`,
    nested_auth_service: `class SessionRecord {}

function authenticateSession(session, token, deviceId, clientIp) {
  if (session) {
    if (token) {
      if (deviceId) {
        if (clientIp) {
          return true;
        }
      }
    }
  }
  return false;
}`
  },

  TypeScript: {
    default: `export class OrderProcessor {
  processOrder(orderId: string, userId: string, token: string, data: any): boolean {
    console.log("Starting process for " + orderId);
    if (!data) return false;
    
    console.log("Validating Token " + token);
    console.log("Fetching user " + userId);
    console.log("Calculating total...");
    console.log("Saving to DB...");
    return true;
  }
}`,
    ecommerce_god_class: `export class EnterpriseOrderService {
  orders: any[] = [];
  createOrder(): void {}
  updateOrder(): void {}
  cancelOrder(): void {}
  refundOrder(): void {}
  notifyCustomer(): void {}
  syncWarehouse(): void {}

  checkout(orderId: string, customerId: string, token: string, coupon: string, priority: boolean): boolean {
    if (!orderId || !customerId) return false;
    return true;
  }
}`,
    complex_payment_processor: `export function executePayment(acc: string, rec: string, amount: number, cur: string, routing: string, swift: string, key: string): boolean {
  if (amount <= 0 || !key) return false;
  return true;
}`,
    nested_auth_service: `export class TokenHolder {}

export function verifyCredentials(u: string, p: string, mfa: string, client: string): boolean {
  if (u && p && mfa && client) {
    return true;
  }
  return false;
}`
  }
};

import os
import smtplib
import html
from email.message import EmailMessage

def send_welcome_email(email_address: str, first_name: str, user_id: str, setup_link: str) -> tuple[bool, str]:
    sender_email = os.environ.get("EMAIL_SENDER")
    sender_password = os.environ.get("EMAIL_PASSWORD")
    
    if not sender_email or not sender_password:
        return False, "SMTP credentials not configured in .env"

    try:
        msg = EmailMessage()
        msg['Subject'] = 'Welcome to Nexora - Your Enterprise Account'
        msg['From'] = f"Nexora <{sender_email}>"
        msg['To'] = email_address
        
        safe_fname = html.escape(first_name) 
        safe_userid = html.escape(user_id).upper()
        
        html_content = f"""
        <html>
          <body style="font-family: Arial, sans-serif; background-color: #f4f7f6; margin: 0; padding: 20px;">
            <div style="max-width: 500px; background: white; padding: 30px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); margin: auto;">
              <h2 style="color: #2c3e50; text-align: center;">Welcome to Nexora</h2>
              <p style="color: #555; font-size: 16px;">Hello <strong>{safe_fname}</strong>,</p>
              <p style="color: #555; font-size: 16px;">Your enterprise workspace account has been successfully configured by the Admin.</p>
              
              <div style="background-color: #f8fafc; padding: 15px; border-left: 4px solid #4f46e5; margin: 25px 0;">
                <p style="margin: 0; font-size: 14px; color: #64748b; text-transform: uppercase; font-weight: 600;">Your Official System ID</p>
                <p style="margin: 5px 0 0 0; font-size: 24px; color: #4f46e5; font-weight: 800; letter-spacing: 2px;">{safe_userid}</p>
                <p style="margin: 8px 0 0 0; font-size: 13px; color: #64748b;">You can log into the platform using this ID or your registered email address.</p>
              </div>

              <p style="color: #555; font-size: 16px;">Please click the button below to set your password and activate your account. This secure link expires in 24 hours.</p>
              
              <div style="text-align: center; margin-top: 30px; margin-bottom: 20px;">
                <a href="{setup_link}" style="background-color: #4f46e5; color: white; text-decoration: none; padding: 12px 25px; border-radius: 5px; font-weight: bold; display: inline-block;">Activate & Set Password</a>
              </div>
              
              <p style="color: #555; font-size: 13px; margin-top: 20px;">For any technical issues, kindly reach out to IT Support at <a href="mailto:ITsupport@nexora.com" style="color: #4f46e5; text-decoration: none; font-weight: bold;">ITsupport@nexora.com</a>.</p>
            </div>
          </body>
        </html>
        """
        msg.add_alternative(html_content, subtype='html')

        with smtplib.SMTP_SSL('smtp.gmail.com', 465) as server:
            server.login(sender_email, sender_password)
            server.send_message(msg)
            
        return True, ""
        
    except Exception as e:
        return False, str(e)
      
def send_password_reset_email(email_address: str, username: str, reset_link: str) -> tuple[bool, str]:
    """
    Sends a password reset email with a 15-minute expiry link.
    """
    sender_email = os.environ.get("EMAIL_SENDER")
    sender_password = os.environ.get("EMAIL_PASSWORD")
    
    if not sender_email or not sender_password:
        return False, "SMTP credentials not configured in .env"

    try:
        msg = EmailMessage()
        msg['Subject'] = 'Nexora - Password Reset Link'
        msg['From'] = f"Nexora <{sender_email}>"
        msg['To'] = email_address
        
        safe_username = html.escape(username)
        html_content = f"""
        <html>
          <body style="font-family: Arial, sans-serif; background-color: #f4f7f6; margin: 0; padding: 20px;">
            <div style="max-width: 500px; background: white; padding: 30px; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); margin: auto;">
              <h2 style="color: #2c3e50; text-align: center;">Password Reset Request</h2>
              <p style="color: #555; font-size: 16px;">Hello <strong>{safe_username}</strong>,</p>
              <p style="color: #555; font-size: 16px;">We received a request to reset the password for your Nexora workspace account.</p>
              <p style="color: #555; font-size: 16px;">Click the button below to set a new password. <strong>This link is valid for 15 minutes only.</strong></p>
              <div style="text-align: center; margin-top: 30px; margin-bottom: 25px;">
                <a href="{reset_link}" style="background-color: #4f46e5; color: white; text-decoration: none; padding: 12px 25px; border-radius: 5px; font-weight: bold; display: inline-block;">Reset My Password</a>
              </div>
              <p style="color: #555; font-size: 14px; margin-top: 20px;">If you did not request a password reset, please ignore this email or contact IT Support at <a href="mailto:ITsupport@nexora.com" style="color: #4f46e5; text-decoration: none; font-weight: bold;">ITsupport@nexora.com</a>.</p>
            </div>
          </body>
        </html>
        """
        msg.add_alternative(html_content, subtype='html')

        with smtplib.SMTP_SSL('smtp.gmail.com', 465) as server:
            server.login(sender_email, sender_password)
            server.send_message(msg)
            
        return True, ""
        
    except Exception as e:
        print(f"Failed to send reset email: {str(e)}")
        return False, str(e)
      
def send_quota_warning_email(email_address: str, username: str, used: int, limit: int) -> tuple[bool, str]:
    """Automated Cost Governance: Sends warning when user hits 80% of daily AI limit."""
    sender_email = os.environ.get("EMAIL_SENDER")
    sender_password = os.environ.get("EMAIL_PASSWORD")
    if not sender_email or not sender_password:
        return False, "SMTP credentials not configured"

    try:
        msg = EmailMessage()
        msg['Subject'] = 'Nexora - Approaching Daily AI Limit (80% Used)'
        msg['From'] = f"Nexora Governance <{sender_email}>"
        msg['To'] = email_address
        
        safe_username = html.escape(username)
        html_content = f"""
        <html>
          <body style="font-family: Arial, sans-serif; background-color: #f4f7f6; padding: 20px;">
            <div style="max-width: 500px; background: white; padding: 30px; border-radius: 8px; border-top: 4px solid #f59e0b; margin: auto;">
              <h2 style="color: #b45309; text-align: center;">AI Usage Warning (80%)</h2>
              <p style="color: #555; font-size: 16px;">Hello <strong>{safe_username}</strong>,</p>
              <p style="color: #555; font-size: 16px;">You have consumed <strong>{used} out of {limit}</strong> daily AI queries allocated to your workspace.</p>
              <p style="color: #555; font-size: 15px;">Once you reach 100% ({limit} queries), your AI features (Orion & SentimentIQ) will be automatically locked for the remainder of the day to govern API costs.</p>
              <p style="color: #888; font-size: 13px; margin-top: 25px;">Need a higher limit for an urgent project? Contact your Admin or IT Support at ITsupport@nexora.com.</p>
            </div>
          </body>
        </html>
        """
        msg.add_alternative(html_content, subtype='html')
        with smtplib.SMTP_SSL('smtp.gmail.com', 465) as server:
            server.login(sender_email, sender_password)
            server.send_message(msg)
        return True, ""
    except Exception as e:
        return False, str(e)
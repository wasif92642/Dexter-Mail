package com.dextor.mail;

import android.os.Bundle;

import com.dextor.mail.mail.MailPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MailPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
